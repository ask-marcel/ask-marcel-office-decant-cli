import { prunedAway, withAge } from '../domain/prune-mark.ts';
import { agesOf, planAge, prunedPlanTask } from '../domain/prune-tasks.ts';
import type { Change } from '../domain/change-row.ts';
import { removedChange, writtenChange } from '../domain/item-change.ts';
import type { ItemOf } from '../domain/item-change.ts';
import { renderPlanBoard, renderPlanTaskDocument } from '../domain/plan-document.ts';
import type { BoardRow } from '../domain/plan-document.ts';
import {
  PLAN_STATE_VERSION,
  emptyPlanState,
  goneTasks,
  parsePlanState,
  planRootName,
  planTaskFiles,
  planTaskMarks,
  serializePlanState,
  showsWrongDay,
  withTask,
  withoutTask,
} from '../domain/plan-state.ts';
import type { PlanState, PlannedTask, TaskRecord } from '../domain/plan-state.ts';
import { byOrderHint, labelsOf, taskFingerprint } from '../domain/planner.ts';
import type { Bucket, LabelNames, Plan, PlanTask, TaskDetails } from '../domain/planner.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { Clock } from './ports/clock.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { PlanReader } from './ports/plan-reader.ts';
import type { Progress } from './ports/progress.ts';
import type { StepError } from './ports/step-error.ts';
import type { RunNotes, RunSummary, SourceRun } from './sync-site.ts';
import { REPORT_FILE_NAME, writeReport } from './sync-site.ts';
import { CURSOR_FILE_NAME } from './cursor-files.ts';
import { sameIgnoringCase } from '../domain/kb-path.ts';
import { clearAttempt, gaveUpNotes, givenUpNotes, heldAttempts, isGivenUp, nextAttempt, recordAttempt, triedReads } from '../domain/retry-ledger.ts';
import { withGaveUp } from '../domain/report.ts';
import { letGo, putAside, setAside } from './put-aside.ts';
import type { WriteDown } from './put-aside.ts';
import { recordAll } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';

// The kind of this source, in the run it answers with and in its dry run.
const KIND = 'plan' as const;

export const PLAN_STATE_FILE = '.sync-state.json';

// Planner is read whole each run, so a task a prune deleted is listed again each run: one the state
// does not hold that a prune would delete now stays out. A task opened again comes back.
const prunedOut = (state: PlanState, tasks: ReadonlyArray<PlanTask>): ReadonlyArray<PlanTask> =>
  tasks.filter((task) => {
    const moment = prunedPlanTask(task);
    return state.tasks[task.id] !== undefined || !prunedAway(state.prunedBefore, moment.age, moment.live);
  });

export const BOARD_FILE = '_board.md';

export type SyncPlanDeps = {
  readonly reader: PlanReader;
  readonly files: Files;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly progress: Progress;
  readonly kbRoot: string;
  // How long a path may be as ask-marcel-office-sync writes it: Windows' limit less what stands in front of the
  // knowledge base on disk. Absent, names are not cut for length.
  readonly pathBudget?: number;
  // Where the files this sync lets go that would not move under the archive are written down, so a
  // later run moves them. Absent, such a file is only logged.
  readonly writeDown?: WriteDown;
};

// `formerTitle` is the title the plan's files were written under, when update finds it renamed since.
// `recordChanges` takes the row of each task the run adds, changes or removes, before the state save
// that holds the task.
export type SyncPlanInput = RunFiles & {
  readonly plan: Plan;
  readonly dryRun: boolean;
  readonly concurrency: number;
  readonly formerTitle?: string;
};

export type SyncPlan = (input: SyncPlanInput) => Promise<Result<SourceRun, StepError>>;

const EMPTY: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

const failed = (step: string, cause: string, message: string): Result<never, StepError> => ({ ok: false, error: { step, cause, message } });

type Roots = { readonly root: string };

const rootsOf = (deps: SyncPlanDeps, plan: Plan): Roots => ({ root: `${deps.kbRoot}/${planRootName(plan.title)}` });

// Whether a folder is free for this plan: no state in it, or this plan's own, which a move that stopped
// half way leaves. A state that will not read cannot say whose it is, so it stops the plan, named for
// what it is: renaming a plan does not cure a disk that will not read.
const freeFor = async (deps: SyncPlanDeps, roots: Roots, planId: string): Promise<Result<boolean, StepError>> => {
  const text = await deps.files.readText(`${roots.root}/${PLAN_STATE_FILE}`);
  if (!text.ok) return text.error.kind === 'not-found' ? ok(true) : unreadState(roots, text.error);
  const parsed = parseJson(text.value);
  const state = parsed.ok ? parsePlanState(parsed.value) : parsed;
  return state.ok ? ok(state.value.plan.id === planId) : unreadState(roots, state.error);
};

const unreadState = (roots: Roots, error: { readonly kind: string; readonly message: string }): Result<never, StepError> =>
  failed('placePlan', error.kind, `the state in ${roots.root} will not read: ${error.message}`);

// Where a run reads a plan's state and writes its files, and the plan as its state records it. A plan
// renamed since moves to the folder of its new title, from the folder of its former one. A title
// changed in letter case alone keeps its folder and its recorded title: Windows and macOS read both
// names as one folder. A new title whose folder another plan's state holds stops the plan, since
// moving in would write over that plan.
type Placed = { readonly roots: Roots; readonly recorded: Plan; readonly former?: Roots };

const placedOf = async (deps: SyncPlanDeps, input: SyncPlanInput): Promise<Result<Placed, StepError>> => {
  const roots = rootsOf(deps, input.plan);
  if (input.formerTitle === undefined) return ok({ roots, recorded: input.plan });
  const recorded = { ...input.plan, title: input.formerTitle };
  const former = rootsOf(deps, recorded);
  if (sameIgnoringCase(former.root, roots.root)) return ok({ roots: former, recorded });
  const free = await freeFor(deps, roots, input.plan.id);
  if (!free.ok) return free;
  if (!free.value) return failed('placePlan', 'folder-taken', `the folder of the title ${input.plan.title} holds another plan; rename one of them`);
  return ok({ roots, recorded: input.plan, former });
};

// What the folder of an earlier title holds beside the pages, which no task record names: put aside
// once the run under the new title has saved its own.
const FOLDER_FILES = [PLAN_STATE_FILE, CURSOR_FILE_NAME, BOARD_FILE, REPORT_FILE_NAME];

const leaveFolder = async (deps: SyncPlanDeps, former: Roots): Promise<void> => {
  const held: string[] = [];
  for (const name of FOLDER_FILES) {
    const path = `${former.root}/${name}`;
    const there = await deps.files.exists(path);
    if (there.ok && there.value) held.push(path);
  }
  for (const missed of await putAside(deps, held)) deps.logger.warn('archive.failed', { path: missed.path, cause: missed.error.kind });
};

// No state file is the first run; one that will not parse, as JSON or as a state, is started over
// with a warning. The plan travels in from the run, so a renamed plan is recorded under its name.
const loadState = async (deps: SyncPlanDeps, roots: Roots, plan: Plan): Promise<PlanState> => {
  const text = await deps.files.readText(`${roots.root}/${PLAN_STATE_FILE}`);
  if (!text.ok) return emptyPlanState(plan);
  const parsed = parseJson(text.value);
  const state = parsed.ok ? parsePlanState(parsed.value) : parsed;
  if (state.ok) return { ...state.value, plan, source: { kind: 'plan', id: plan.id, name: plan.title } };
  deps.logger.warn('plan-state.unreadable', { plan: plan.id, cause: state.error.message });
  return emptyPlanState(plan);
};

// A task read whole: its card and its details. The details failing costs the task and not the run.
type DetailedRead = { readonly task: PlanTask; readonly details: TaskDetails; readonly failed?: undefined };

type Read = DetailedRead | { readonly task: PlanTask; readonly details?: undefined; readonly failed: string };

const readOne = async (deps: SyncPlanDeps, task: PlanTask): Promise<Read> => {
  const details = await deps.reader.details(task.id);
  return details.ok ? { task, details: details.value } : { task, failed: details.error.message };
};

const inWindows = async <T, U>(items: ReadonlyArray<T>, size: number, each: (item: T) => Promise<U>): Promise<ReadonlyArray<U>> => {
  const done: U[] = [];
  for (let at = 0; at < items.length; at += size) done.push(...(await Promise.all(items.slice(at, at + size).map(each))));
  return done;
};

// The names behind the assignee ids, each asked once a run; one that cannot be read is shown by
// its id, which is still true, rather than dropped.
const namesOf = async (deps: SyncPlanDeps, tasks: ReadonlyArray<PlanTask>, concurrency: number): Promise<ReadonlyMap<string, string>> => {
  const ids = [...new Set(tasks.flatMap((task) => task.assigneeIds))];
  const named = await inWindows(ids, concurrency, async (id) => {
    const name = await deps.reader.userName(id);
    if (name.ok) return [id, name.value] as const;
    deps.logger.warn('assignee.unnamed', { user: id, cause: name.error.kind });
    return [id, id] as const;
  });
  return new Map(named);
};

const assigneesOf = (task: PlanTask, names: ReadonlyMap<string, string>): ReadonlyArray<string> => task.assigneeIds.map((id) => names.get(id) ?? id);

// The names a plan gives its labels, read once a run. A plan whose details cannot be read has its
// labels left out, which is what a page said before they could be named, and the log says why.
const labelNamesOf = async (deps: SyncPlanDeps, plan: Plan): Promise<LabelNames> => {
  const named = await deps.reader.labelNames(plan.id);
  if (named.ok) return named.value;
  deps.logger.warn('labels.unnamed', { plan: plan.id, cause: named.error.kind });
  return new Map();
};

// Who a task is assigned to and what its labels are called, both looked up apart from the card.
type Names = { readonly people: ReadonlyMap<string, string>; readonly labels: LabelNames };

type Done = {
  readonly apply: (state: PlanState) => PlanState;
  readonly counted: Partial<RunSummary>;
  readonly notes: Partial<RunNotes>;
  readonly rows?: ReadonlyArray<Change>;
};

const itemOf = (deps: SyncPlanDeps, input: SyncPlanInput, id: string): ItemOf => ({ sourceKind: 'plan', source: input.plan.title, key: id, kbRoot: deps.kbRoot });

// The note put aside, and where it went under the archive when it went there.
const moveAside = async (deps: SyncPlanDeps, output: string, what: string): Promise<string | undefined> => {
  const aside = await setAside(deps, [output]);
  await letGo(deps, aside);
  for (const missed of aside.failed) deps.logger.warn(`${what}.failed`, { path: missed.path, cause: missed.error.kind });
  return aside.moved[0]?.to;
};

type Writing = { readonly read: Read; readonly planned: PlannedTask };

type DetailedWriting = { readonly read: DetailedRead; readonly planned: PlannedTask };

const hasDetails = (entry: Writing): entry is DetailedWriting => entry.read.details !== undefined;

const writeOne = async (deps: SyncPlanDeps, input: SyncPlanInput, state: PlanState, names: Names, entry: DetailedWriting): Promise<Done> => {
  const { read, planned } = entry;
  const labels = labelsOf(read.task, names.labels);
  const page = renderPlanTaskDocument({
    task: read.task,
    details: read.details,
    plan: input.plan,
    bucket: planned.bucket,
    labels,
    assignees: assigneesOf(read.task, names.people),
    syncedAt: deps.clock.nowIso(),
  });
  const written = await deps.files.writeText(planned.file, page);
  const id = read.task.id;
  const fingerprint = taskFingerprint(read.task, read.details, labels);
  if (!written.ok) {
    deps.logger.warn('task.failed', { task: id, cause: written.error.kind });
    const attempt = nextAttempt(state.retry?.[id], fingerprint, read.task.title, written.error.message);
    // Out of tries now: named under its own heading, not as a failure the next run will try again.
    const notes = isGivenUp(attempt, fingerprint) ? {} : { failed: [{ path: read.task.title, reason: written.error.message }] };
    return { apply: (carried) => ({ ...carried, retry: recordAttempt(carried.retry, id, attempt) }), counted: { failed: 1 }, notes };
  }
  const before = state.tasks[id];
  const archived = before !== undefined && before.file !== planned.file ? await moveAside(deps, before.file, 'supersede') : undefined;
  const record: TaskRecord = { file: planned.file, fingerprint, title: read.task.title, marks: planTaskMarks(read.task, read.details, labels) };
  // Planner gives no time for a change to a task.
  const row = writtenChange({
    item: itemOf(deps, input, id),
    // The same version with other marks is a day an earlier run read wrong, not a change in Planner.
    before: before === undefined ? undefined : { file: before.file, version: before.fingerprint, marks: before.fingerprint === fingerprint ? record.marks : before.marks },
    after: { file: planned.file, version: fingerprint, marks: record.marks },
    archived,
  });
  return {
    apply: (carried) => withAge({ ...withTask(carried, id, record), retry: clearAttempt(carried.retry, id) }, id, planAge(read.task)),
    counted: { converted: 1 },
    notes: {},
    rows: row === undefined ? [] : [row],
  };
};

const archiveGone = async (deps: SyncPlanDeps, input: SyncPlanInput, gone: { readonly id: string; readonly record: TaskRecord }): Promise<Done> => {
  const archived = await moveAside(deps, gone.record.file, 'archive');
  return {
    apply: (carried) => withoutTask(carried, gone.id),
    counted: { archived: 1 },
    notes: { archived: [{ path: gone.record.title, reason: 'no longer in the plan' }] },
    rows: [removedChange(itemOf(deps, input, gone.id), gone.record.file, archived)],
  };
};

const counted = (summary: RunSummary, results: ReadonlyArray<Done>): RunSummary =>
  results.reduce(
    (carried, done) => ({
      ...carried,
      converted: carried.converted + (done.counted.converted ?? 0),
      archived: carried.archived + (done.counted.archived ?? 0),
      failed: carried.failed + (done.counted.failed ?? 0),
    }),
    summary
  );

const noted = (notes: RunNotes, results: ReadonlyArray<Done>): RunNotes => ({
  ...notes,
  failed: [...notes.failed, ...results.flatMap((done) => done.notes.failed ?? [])],
  archived: [...notes.archived, ...results.flatMap((done) => done.notes.archived ?? [])],
});

// `rows` wait for the next state save, which hands them over first: a row is on disk before the state
// that stops the next run from giving it again.
type Progressing = {
  readonly summary: RunSummary;
  readonly notes: RunNotes;
  readonly state: PlanState;
  // The ledger as the run found it: an item out of tries since then is one this run gave up on.
  readonly before: PlanState['retry'];
  readonly rows: ReadonlyArray<Change>;
};

const fold = (carried: Progressing, results: ReadonlyArray<Done>): Progressing => ({
  summary: counted(carried.summary, results),
  notes: noted(carried.notes, results),
  state: results.reduce((state, done) => done.apply(state), carried.state),
  before: carried.before,
  rows: [...carried.rows, ...results.flatMap((done) => done.rows ?? [])],
});

const save = async (deps: SyncPlanDeps, input: SyncPlanInput, roots: Roots, progressing: Progressing): Promise<Result<Progressing, StepError>> => {
  const notes = withGaveUp(progressing.notes, gaveUpNotes(progressing.before, progressing.state.retry));
  const recorded = await recordAll(input, progressing.rows, { kind: KIND, source: input.plan.title, notes });
  if (!recorded.ok) return recorded;
  const written = await deps.files.writeText(`${roots.root}/${PLAN_STATE_FILE}`, serializePlanState({ ...progressing.state, lastRun: deps.clock.nowIso() }));
  return written.ok ? ok({ ...progressing, rows: [] }) : failed('saveState', written.error.kind, written.error.message);
};

// A task is owed when the card or the details moved, when its page belongs somewhere else now, which
// a bucket renamed does without touching the card, when its page has no ids yet or shows a wrong day, or
// when its last write failed, unless it ran out of tries on this version.
// A task whose details could not be read is counted apart, before any page is written.
const owed = (state: PlanState, entries: ReadonlyArray<Writing>, labels: LabelNames): ReadonlyArray<DetailedWriting> =>
  entries.filter(hasDetails).filter(({ read, planned }) => {
    const record = state.tasks[read.task.id];
    const named = labelsOf(read.task, labels);
    const fingerprint = taskFingerprint(read.task, read.details, named);
    const tried = state.retry?.[read.task.id];
    const stale =
      record?.fingerprint !== fingerprint ||
      record.file !== planned.file ||
      record.marks === undefined ||
      tried?.version === fingerprint ||
      showsWrongDay(state, read.task, (task) => planTaskMarks(task, read.details, named));
    return stale && !isGivenUp(tried, fingerprint);
  });

const writePages = async (
  deps: SyncPlanDeps,
  input: SyncPlanInput,
  roots: Roots,
  carried: Progressing,
  work: ReadonlyArray<DetailedWriting>,
  names: Names
): Promise<Result<Progressing, StepError>> => {
  let progressing = carried;
  for (let at = 0; at < work.length; at += input.concurrency) {
    const window = work.slice(at, at + input.concurrency);
    const results = await Promise.all(window.map((entry) => writeOne(deps, input, progressing.state, names, entry)));
    for (const entry of window) deps.progress.step(entry.read.task.title);
    const saved = await save(deps, input, roots, fold(progressing, results));
    if (!saved.ok) return saved;
    progressing = saved.value;
  }
  return ok(progressing);
};

// The board is drawn from the whole plan in the board's own order, lanes then cards, and written
// again whenever any page was owed or put aside, and on the first run.
const writeBoard = async (deps: SyncPlanDeps, input: SyncPlanInput, roots: Roots, entries: ReadonlyArray<Writing>, buckets: ReadonlyArray<Bucket>, names: Names): Promise<void> => {
  const rank = new Map([...buckets].sort(byOrderHint).map((bucket, index) => [bucket.id, index] as const));
  const rows: ReadonlyArray<BoardRow> = [...entries]
    .sort(
      (left, right) =>
        (rank.get(left.read.task.bucketId) ?? buckets.length) - (rank.get(right.read.task.bucketId) ?? buckets.length) || byOrderHint(left.read.task, right.read.task)
    )
    .map(({ read, planned }) => ({
      bucket: planned.bucket,
      task: read.task,
      labels: labelsOf(read.task, names.labels),
      assignees: assigneesOf(read.task, names.people),
      link: planned.file.slice(roots.root.length + 1),
    }));
  const written = await deps.files.writeText(`${roots.root}/${BOARD_FILE}`, renderPlanBoard({ plan: input.plan, rows, syncedAt: deps.clock.nowIso() }));
  if (!written.ok) deps.logger.warn('board.failed', { cause: written.error.kind });
};

type Listed = { readonly buckets: ReadonlyArray<Bucket>; readonly tasks: ReadonlyArray<PlanTask> };

const listed = async (deps: SyncPlanDeps, plan: Plan): Promise<Result<Listed, StepError>> => {
  const buckets = await deps.reader.buckets(plan.id);
  if (!buckets.ok) return failed('listBuckets', buckets.error.kind, buckets.error.message);
  const tasks = await deps.reader.tasks(plan.id);
  if (!tasks.ok) return failed('listTasks', tasks.error.kind, tasks.error.message);
  deps.logger.info('plan.listed', { plan: plan.id, buckets: buckets.value.length, tasks: tasks.value.length });
  return ok({ buckets: buckets.value, tasks: tasks.value });
};

const finish = async (deps: SyncPlanDeps, input: SyncPlanInput, roots: Roots, before: PlanState, done: Progressing): Promise<Result<SourceRun, StepError>> => {
  const saved = await save(deps, input, roots, done);
  if (!saved.ok) return saved;
  const notes = withGaveUp({ ...done.notes, givenUp: givenUpNotes(done.state.retry) }, gaveUpNotes(before.retry, done.state.retry));
  await writeReport(deps, input, roots.root, input.plan.title, done.summary, notes);
  return ok({ id: input.plan.id, kind: KIND, source: input.plan.title, summary: done.summary, notes });
};

// Every task's details are read on every run, so one that could not be read is asked for again each
// time: named as a failure for three runs, then given up on.
const triedDetails = (state: PlanState, entries: ReadonlyArray<Writing>): Progressing => {
  const unread = entries.flatMap(({ read }) => (read.failed === undefined ? [] : [{ id: read.task.id, name: read.task.title, reason: read.failed }]));
  const tried = triedReads(
    state.retry,
    entries.filter(hasDetails).map(({ read }) => read.task.id),
    unread
  );
  return { summary: { ...EMPTY, failed: tried.tried }, notes: { ...NO_NOTES, failed: tried.failed }, state: { ...state, retry: tried.retry }, before: state.retry, rows: [] };
};

const boardOwed = (changed: number, state: PlanState, former: Roots | undefined): boolean => changed > 0 || state.lastRun.length === 0 || former !== undefined;

export const createSyncPlan =
  (deps: SyncPlanDeps): SyncPlan =>
  async (input) => {
    const where = await placedOf(deps, input);
    if (!where.ok) return where;
    // A plan renamed reads its state where its files are, and places every task under the new title.
    const { roots, former } = where.value;
    const state: PlanState = { ...(await loadState(deps, former ?? roots, where.value.recorded)), version: PLAN_STATE_VERSION };
    const read = await listed(deps, input.plan);
    if (!read.ok) return read;
    const plan = { ...read, value: { ...read.value, tasks: prunedOut(state, read.value.tasks) } };
    const labels = await labelNamesOf(deps, input.plan);
    // Every task is placed, so the board can link each page and a bucket renamed is noticed.
    const placed = planTaskFiles(roots.root, plan.value.tasks, plan.value.buckets, state, deps.pathBudget);
    const entries = await inWindows(placed, input.concurrency, async (planned): Promise<Writing> => ({ read: await readOne(deps, planned.task), planned }));
    const work = owed(state, entries, labels);
    if (input.dryRun) return ok({ id: input.plan.id, kind: KIND, source: input.plan.title, summary: { ...EMPTY, queued: work.length }, notes: NO_NOTES });
    const names: Names = { people: await namesOf(deps, plan.value.tasks, input.concurrency), labels };
    deps.progress.start(work.length, input.plan.title);
    const opening = triedDetails(state, entries);
    const written = await writePages(deps, input, roots, opening, work, names);
    deps.progress.done();
    if (!written.ok) return written;
    const gone = goneTasks(state, plan.value.tasks);
    const folded = fold(written.value, await Promise.all(gone.map((entry) => archiveGone(deps, input, entry))));
    // A task the plan no longer holds leaves the ledger too: given up on, it would be named in every report.
    // The age of each task listed, written or not, so a prune can tell when a done task was completed.
    const done = {
      ...folded,
      state: { ...folded.state, retry: heldAttempts(folded.state.retry, new Set(plan.value.tasks.map((task) => task.id))), ages: agesOf(plan.value.tasks, planAge) },
    };
    // A task whose details failed this run still has its card, and the board is drawn again with it; a
    // plan that moved draws it in its new folder.
    if (boardOwed(work.length + gone.length + opening.summary.failed, state, former)) await writeBoard(deps, input, roots, entries, plan.value.buckets, names);
    const finished = await finish(deps, input, roots, state, done);
    if (finished.ok && former !== undefined) await leaveFolder(deps, former);
    return finished;
  };
