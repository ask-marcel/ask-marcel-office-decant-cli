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
import type { BoardLack, PlanState, PlannedTask, TaskRecord } from '../domain/plan-state.ts';
import { byOrderHint, labelsOf, taskFingerprint } from '../domain/planner.ts';
import type { Bucket, Plan, PlanTask } from '../domain/planner.ts';
import type { ReportEntry } from '../domain/report.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { Clock } from './ports/clock.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { PlanReader } from './ports/plan-reader.ts';
import type { Progress } from './ports/progress.ts';
import { refusedStep } from './refused-step.ts';
import type { StepError } from './ports/step-error.ts';
import { readState } from './state-file.ts';
import type { RunNotes, RunSummary, SourceRun } from './sync-site.ts';
import { REPORT_FILE_NAME, writeReport } from './sync-site.ts';
import { CURSOR_FILE_NAME } from './cursor-files.ts';
import { sameIgnoringCase } from '../domain/kb-path.ts';
import type { Unread } from '../domain/retry-ledger.ts';
import { planNames } from '../domain/plan-names.ts';
import { boardShowsId, labelsOfPlan, owedNames, peopleOfPlan, readNames, showsId, unreadNames, withIdsShown } from './plan-names.ts';
import type { Labels, People } from './plan-names.ts';
import { clearAttempt, gaveUpNotes, givenUpNotes, heldAttempts, isGivenUp, isLeftAlone, nextAttempt, recordAttempt, triedReads } from '../domain/retry-ledger.ts';
import { dayOfRun } from '../domain/retry-policy.ts';
import { withGaveUp } from '../domain/report.ts';
import type { LastTries } from './last-tries.ts';
import { inReadOrder, readDetails, unreadTasks } from './plan-details.ts';
import type { DetailedRead, TaskRead } from './plan-details.ts';
import { letGo, putAside, setAside } from './put-aside.ts';
import { NOTE_TEXTS_FILE } from '../domain/note-texts.ts';
import type { WriteDown } from './put-aside.ts';
import { recordAll } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';
import type { Repairs } from './repairs.ts';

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
  // How a task out of tries is asked for: one time a day, with no wait.
  readonly lastTries?: LastTries;
  readonly lastRun?: string;
  // Where the notes are named that a one-time repair writes again.
  readonly repairs?: Pick<Repairs, 'name' | 'isNamed' | 'called'>;
};

// `formerTitle` is the title the plan's files were written under, when update finds it renamed since.
// `recordChanges` takes the row of each task the run adds, changes or removes, before the state save
// that holds the task.
export type SyncPlanInput = RunFiles & {
  readonly plan: Plan;
  readonly dryRun: boolean;
  readonly concurrency: number;
  readonly formerTitle?: string;
  // The folder of this title, and the one that the plan has now. Absent, the titles say them.
  readonly folder?: string;
  readonly formerFolder?: string;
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
  const rootAt = (folder: string | undefined, plan: Plan): Roots => (folder === undefined ? rootsOf(deps, plan) : { root: `${deps.kbRoot}/${folder}` });
  const roots = rootAt(input.folder, input.plan);
  if (input.formerTitle === undefined) return ok({ roots, recorded: input.plan });
  const recorded = { ...input.plan, title: input.formerTitle };
  const former = rootAt(input.formerFolder, recorded);
  if (sameIgnoringCase(rootsOf(deps, recorded).root, rootsOf(deps, input.plan).root)) return ok({ roots: former, recorded });
  const free = await freeFor(deps, roots, input.plan.id);
  if (!free.ok) return free;
  if (!free.value) return failed('placePlan', 'folder-taken', `the folder of the title ${input.plan.title} holds another plan; rename one of them`);
  return ok({ roots, recorded: input.plan, former });
};

// What the folder of an earlier title holds beside the pages, which no task record names: put aside
// once the run under the new title has saved its own.
const FOLDER_FILES = [PLAN_STATE_FILE, CURSOR_FILE_NAME, BOARD_FILE, REPORT_FILE_NAME, NOTE_TEXTS_FILE];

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
const loadState = async (deps: SyncPlanDeps, roots: Roots, plan: Plan): Promise<Result<PlanState, StepError>> => {
  const held = await readState(deps.files, `${roots.root}/${PLAN_STATE_FILE}`, parsePlanState, ({ message }) =>
    deps.logger.warn('plan-state.unreadable', { plan: plan.id, cause: message })
  );
  if (!held.ok) return held;
  return ok(held.value === undefined ? emptyPlanState(plan) : { ...held.value, plan, source: { kind: 'plan', id: plan.id, name: plan.title } });
};

const inWindows = async <T, U>(items: ReadonlyArray<T>, size: number, each: (item: T) => Promise<U>): Promise<ReadonlyArray<U>> => {
  const done: U[] = [];
  for (let at = 0; at < items.length; at += size) done.push(...(await Promise.all(items.slice(at, at + size).map(each))));
  return done;
};

const assigneesOf = (task: PlanTask, names: ReadonlyMap<string, string>): ReadonlyArray<string> => task.assigneeIds.map((id) => names.get(id) ?? id);

// Who a task is assigned to and what its labels are called, both looked up apart from the card.
type Names = { readonly people: People; readonly labels: Labels };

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

type Writing = { readonly read: TaskRead; readonly planned: PlannedTask };

type DetailedWriting = { readonly read: DetailedRead; readonly planned: PlannedTask };

const hasDetails = (entry: Writing): entry is DetailedWriting => entry.read.details !== undefined;

// What the note about to be written goes without: the people shown by id, and the labels.
const shownWithout = (task: PlanTask, names: Names): Pick<TaskRecord, 'unnamed' | 'unlabelled'> => {
  const unnamed = task.assigneeIds.filter((id) => names.people.unnamed.has(id));
  return { ...(unnamed.length === 0 ? {} : { unnamed }), ...(names.labels.known || task.labels.length === 0 ? {} : { unlabelled: true }) };
};

// Whether a record stands for this version of the card and its details, whatever its labels were called.
const sameVersion = (record: TaskRecord, read: DetailedRead): boolean => {
  const bare = taskFingerprint(read.task, read.details, []);
  return record.fingerprint === bare || record.fingerprint.startsWith(`${bare} `);
};

// Whether nothing changed in Planner since that record: its version, or one that only lacks the labels.
const unchanged = (before: TaskRecord, read: DetailedRead, fingerprint: string): boolean =>
  before.fingerprint === fingerprint || (before.unlabelled === true && sameVersion(before, read));

const writeOne = async (deps: SyncPlanDeps, input: SyncPlanInput, state: PlanState, names: Names, entry: DetailedWriting): Promise<Done> => {
  const { read, planned } = entry;
  const labels = labelsOf(read.task, names.labels.names);
  const page = renderPlanTaskDocument({
    task: read.task,
    details: read.details,
    plan: input.plan,
    bucket: planned.bucket,
    labels,
    assignees: assigneesOf(read.task, names.people.names),
    syncedAt: deps.clock.nowIso(),
  });
  const written = await deps.files.writeText(planned.file, page);
  const id = read.task.id;
  const fingerprint = taskFingerprint(read.task, read.details, labels);
  if (!written.ok) {
    deps.logger.warn('task.failed', { task: id, cause: written.error.kind });
    const attempt = nextAttempt(state.retry?.[id], fingerprint, read.task.title, written.error.message, dayOfRun(deps.clock.nowIso()));
    // Out of tries now: named under its own heading, not as a failure the next run will try again.
    const notes = isGivenUp(attempt, fingerprint) ? {} : { failed: [{ path: read.task.title, reason: written.error.message }] };
    return { apply: (carried) => ({ ...carried, retry: recordAttempt(carried.retry, id, attempt) }), counted: { failed: 1 }, notes };
  }
  const before = state.tasks[id];
  const archived = before !== undefined && before.file !== planned.file ? await moveAside(deps, before.file, 'supersede') : undefined;
  const record: TaskRecord = {
    ...{ file: planned.file, fingerprint, title: read.task.title, marks: planTaskMarks(read.task, read.details, labels) },
    ...shownWithout(read.task, names),
  };
  // Planner gives no time for a change to a task.
  const row = writtenChange({
    item: itemOf(deps, input, id),
    // The same version with other marks is a day an earlier run read wrong, or labels it could not name,
    // not a change in Planner.
    before: before === undefined ? undefined : { file: before.file, version: before.fingerprint, marks: unchanged(before, read, fingerprint) ? record.marks : before.marks },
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

const NOBODY: People = { names: new Map(), unnamed: new Map() };

// A note of another version of the card, in another place, or from before the ids were kept.
const movedOn = (record: TaskRecord, file: string, same: boolean): boolean => !same || record.file !== file || record.marks === undefined;

// A task is owed when the card or the details moved, when its page belongs somewhere else now, which
// a bucket renamed does without touching the card, when its page has no ids yet or shows a wrong day, or
// when its last write failed, unless it ran out of tries on this version. While nobody knows what the
// labels are called, they say nothing of a change; and a note that shows a person by id is owed once the
// name is known.
// A task whose details could not be read is counted apart, before any page is written.
const owed = (state: PlanState, entries: ReadonlyArray<Writing>, labels: Labels, today: string, people = NOBODY): ReadonlyArray<DetailedWriting> =>
  entries.filter(hasDetails).filter(({ read, planned }) => {
    const record = state.tasks[read.task.id];
    const named = labelsOf(read.task, labels.names);
    const fingerprint = taskFingerprint(read.task, read.details, named);
    const tried = state.retry?.[read.task.id];
    const stale =
      record === undefined ||
      movedOn(record, planned.file, labels.known ? record.fingerprint === fingerprint : sameVersion(record, read)) ||
      tried?.version === fingerprint ||
      showsId(record, people) ||
      showsWrongDay(state, read.task, (task) => planTaskMarks(task, read.details, named));
    return stale && !isLeftAlone(tried, fingerprint, today);
  });

// The notes to write although nothing changed in Planner, such as one with a wrong day of version 0.3.0, or one that shows
// a person by an id whose name is known now. The board is one when nothing else is on the way to it.
const notesToMend = (state: PlanState, work: ReadonlyArray<DetailedWriting>, names: Names, gone: number, board: string): ReadonlyArray<string> => {
  const files = work.flatMap(({ read, planned }) => {
    const record = state.tasks[read.task.id];
    if (record === undefined || record.file !== planned.file) return [];
    return record.fingerprint === taskFingerprint(read.task, read.details, labelsOf(read.task, names.labels.names)) ? [record.file] : [];
  });
  const isMended = gone === 0 && files.length > 0 && files.length === work.length;
  return isMended || state.board === 'unmended' ? [...files, board] : files;
};

// The new notes of a plan whose place can hold a file already: the plan was in this folder before, under the same title, or a
// run was killed. No record tells of that file, so nobody knows whether a person wrote in it.
const notesToFind = (state: PlanState, work: ReadonlyArray<DetailedWriting>): ReadonlyArray<string> => {
  const recorded = new Set(Object.values(state.tasks).map(({ file }) => file));
  return work.map(({ planned }) => planned.file).filter((file) => !recorded.has(file));
};

const tellRepairs = ({ repairs }: SyncPlanDeps, people: People, notes: ReadonlyArray<string>): void => {
  repairs?.called(people.names);
  repairs?.name(notes);
};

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

// What a board lacks after a run, and its entry in the report when the disk refused it.
type Drawn = { readonly lack: BoardLack | undefined; readonly failed: ReadonlyArray<ReportEntry> };

// The board is drawn from the whole plan in the board's own order, lanes then cards, and written
// again whenever any page was owed or put aside, and on the first run.
const writeBoard = async (
  deps: SyncPlanDeps,
  input: SyncPlanInput,
  roots: Roots,
  entries: ReadonlyArray<Writing>,
  buckets: ReadonlyArray<Bucket>,
  names: Names
): Promise<Drawn> => {
  const rank = new Map([...buckets].sort(byOrderHint).map((bucket, index) => [bucket.id, index] as const));
  const rows: ReadonlyArray<BoardRow> = [...entries]
    .sort(
      (left, right) =>
        (rank.get(left.read.task.bucketId) ?? buckets.length) - (rank.get(right.read.task.bucketId) ?? buckets.length) || byOrderHint(left.read.task, right.read.task)
    )
    .map(({ read, planned }) => ({
      bucket: planned.bucket,
      task: read.task,
      labels: labelsOf(read.task, names.labels.names),
      assignees: assigneesOf(read.task, names.people.names),
      link: planned.file.slice(roots.root.length + 1),
    }));
  const board = `${roots.root}/${BOARD_FILE}`;
  const written = await deps.files.writeText(board, renderPlanBoard({ plan: input.plan, rows, syncedAt: deps.clock.nowIso() }));
  if (!written.ok) {
    deps.logger.warn('board.failed', { cause: written.error.kind });
    return { lack: deps.repairs?.isNamed(board) === true ? 'unmended' : 'unwritten', failed: [{ path: BOARD_FILE, reason: written.error.message }] };
  }
  return { lack: !names.labels.known && entries.some(({ read }) => read.task.labels.length > 0) ? 'unlabelled' : undefined, failed: [] };
};

type Listed = { readonly buckets: ReadonlyArray<Bucket>; readonly tasks: ReadonlyArray<PlanTask> };

const listed = async (deps: SyncPlanDeps, plan: Plan): Promise<Result<Listed, StepError>> => {
  const buckets = await deps.reader.buckets(plan.id);
  if (!buckets.ok) return refusedStep('listBuckets', buckets.error);
  const tasks = await deps.reader.tasks(plan.id);
  if (!tasks.ok) return refusedStep('listTasks', tasks.error);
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

// What the board lacks before the first card is written. A run that is stopped before the board leaves the words in it to
// the next one.
const lackBefore = ({ repairs }: SyncPlanDeps, roots: Roots, state: PlanState): BoardLack | undefined =>
  repairs?.isNamed(`${roots.root}/${BOARD_FILE}`) === true ? 'unmended' : state.board;

// A task whose details could not be read is named as a failure for three runs, then given up on, and named
// again on each day that asked for it in vain. The names are counted the same way.
const triedReadsOf = (state: PlanState, entries: ReadonlyArray<Writing>, names: Names, owing: ReadonlyArray<Unread>, today: string): Progressing => {
  const tried = triedReads(
    state.retry,
    [...entries.filter(hasDetails).map(({ read }) => read.task.id), ...readNames(names.labels, names.people)],
    [...unreadTasks(entries.map(({ read }) => read)), ...owing],
    today
  );
  return { summary: { ...EMPTY, failed: tried.tried }, notes: { ...NO_NOTES, failed: tried.failed }, state: { ...state, retry: tried.retry }, before: state.retry, rows: [] };
};

const withBoard = (done: Progressing, { lack, failed: refused }: Drawn): Progressing => ({
  ...done,
  summary: { ...done.summary, failed: done.summary.failed + refused.length },
  notes: { ...done.notes, failed: [...done.notes.failed, ...refused] },
  state: { ...done.state, board: lack },
});

const boardOwed = (changed: number, state: PlanState, former: Roots | undefined): boolean => changed > 0 || state.lastRun.length === 0 || former !== undefined;

type Board = {
  readonly deps: SyncPlanDeps;
  readonly input: SyncPlanInput;
  readonly roots: Roots;
  readonly entries: ReadonlyArray<Writing>;
  readonly buckets: ReadonlyArray<Bucket>;
  readonly names: Names;
};

// Drawn when something on it changed, when it lacks what is known now, or when it shows a person by id whose
// name is known now. Answers with what it lacks after that. With nothing changed in Planner, the words of a person in it are
// looked for first, as in a note that a repair writes again.
const redrawBoard = async ({ deps, input, roots, entries, buckets, names }: Board, changed: number, isOwed: boolean, lack: BoardLack | undefined): Promise<Drawn> => {
  const board = `${roots.root}/${BOARD_FILE}`;
  const curable = lack === 'unwritten' || lack === 'unmended' || (lack === 'unlabelled' && names.labels.known);
  if (!isOwed && !curable && !(await boardShowsId(deps.files, board, names.people))) return { lack, failed: [] };
  if (changed === 0) deps.repairs?.name([board]);
  return writeBoard(deps, input, roots, entries, buckets, names);
};

// A plan renamed reads its state where its files are, and places every task under the new title.
const openPlan = async (deps: SyncPlanDeps, input: SyncPlanInput): Promise<Result<Placed & { readonly loaded: PlanState }, StepError>> => {
  const where = await placedOf(deps, input);
  if (!where.ok) return where;
  const { roots, former, recorded } = where.value;
  const held = await loadState(deps, former ?? roots, recorded);
  return held.ok ? ok({ ...where.value, loaded: { ...held.value, version: PLAN_STATE_VERSION } }) : held;
};

export const createSyncPlan =
  (run: SyncPlanDeps): SyncPlan =>
  async (input) => {
    const opened = await openPlan(run, input);
    if (!opened.ok) return opened;
    const { roots, former, loaded } = opened.value;
    const deps: SyncPlanDeps = { ...run, lastRun: loaded.lastRun };
    const read = await listed(deps, input.plan);
    if (!read.ok) return read;
    const plan = { ...read, value: { ...read.value, tasks: prunedOut(loaded, read.value.tasks) } };
    const today = dayOfRun(deps.clock.nowIso());
    const labels = await labelsOfPlan(deps, input.plan, loaded, today);
    // Every task is placed, so the board can link each page and a bucket renamed is noticed.
    const placed = planTaskFiles(roots.root, plan.value.tasks, plan.value.buckets, loaded, deps.pathBudget);
    const ordered = inReadOrder(placed, loaded.retry);
    const entries = await inWindows(ordered, input.concurrency, async (planned): Promise<Writing> => ({
      read: await readDetails(deps, loaded.retry, planned.task, today),
      planned,
    }));
    if (input.dryRun)
      return ok({ id: input.plan.id, kind: KIND, source: input.plan.title, summary: { ...EMPTY, queued: owed(loaded, entries, labels, today).length }, notes: NO_NOTES });
    const people = await peopleOfPlan(deps, plan.value.tasks, input.concurrency, loaded, today);
    const names: Names = { people, labels };
    const shown = await withIdsShown(deps, loaded, plan.value.tasks);
    const state: PlanState = { ...shown, names: planNames(people.names, labels.known ? labels.names : undefined) };
    const work = owed(state, entries, labels, today, people);
    const gone = goneTasks(state, plan.value.tasks);
    const owing = unreadNames(input.plan, plan.value.tasks, labels, people);
    deps.progress.start(work.length, input.plan.title);
    const boardFile = `${roots.root}/${BOARD_FILE}`;
    tellRepairs(deps, names.people, [...notesToMend(state, work, names, gone.length, boardFile), ...notesToFind(state, work), ...(former === undefined ? [] : [boardFile])]);
    const lack = lackBefore(deps, roots, state);
    // Each save on the way says that the board is behind its cards, so a run that is killed leaves it to the next one. One
    // that a repair has to draw stays that one, since the words in it are still to be looked for.
    const opening = triedReadsOf({ ...state, board: lack === 'unmended' ? lack : 'unwritten' }, entries, names, owing, today);
    const written = await writePages(deps, input, roots, opening, work, names);
    deps.progress.done();
    if (!written.ok) return written;
    const held = new Set([...plan.value.tasks.map((task) => task.id), ...owedNames(plan.value.tasks, labels, people)]);
    const folded = fold(written.value, await Promise.all(gone.map((entry) => archiveGone(deps, input, entry))));
    // A task the plan no longer holds leaves the ledger too: given up on, it would be named in every report.
    // The age of each task listed, written or not, so a prune can tell when a done task was completed.
    const done = {
      ...folded,
      state: { ...folded.state, retry: heldAttempts(folded.state.retry, held), ages: agesOf(plan.value.tasks, planAge) },
    };
    // A task whose details were refused by this run still has its card, and the board is drawn again with it; a plan that
    // moved draws it in its new folder. A name that was refused changes nothing on it.
    const changed = work.length + gone.length + unreadTasks(entries.map((entry) => entry.read)).length;
    const board = await redrawBoard({ deps, input, roots, entries, buckets: plan.value.buckets, names }, changed, boardOwed(changed, state, former), lack);
    const finished = await finish(deps, input, roots, state, withBoard(done, board));
    if (finished.ok && former !== undefined) await leaveFolder(deps, former);
    return finished;
  };
