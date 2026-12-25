import type { Change } from '../domain/change-row.ts';
import { INDEX_FILE } from '../domain/index-page.ts';
import { removedChange, writtenChange } from '../domain/item-change.ts';
import type { ItemOf, Marks } from '../domain/item-change.ts';
import { sameIgnoringCase } from '../domain/kb-path.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import { renderTaskDocument } from '../domain/todo-document.ts';
import { todoIndexPage } from '../domain/todo-index.ts';
import { prunedAway, withAge } from '../domain/prune-mark.ts';
import { agesOf, prunedTodo, todoAge } from '../domain/prune-tasks.ts';
import { TODO_STATE_VERSION, emptyTodoState, parseTodoState, serializeTodoState, taskMarks, todoRootName, todoWorklist, withTask, withoutTask } from '../domain/todo-state.ts';
import type { PlannedTask, TaskRecord, TodoState } from '../domain/todo-state.ts';
import type { TodoTask } from '../domain/todo-task.ts';
import type { Clock } from './ports/clock.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { Progress } from './ports/progress.ts';
import { refusedStep } from './refused-step.ts';
import type { StepError } from './ports/step-error.ts';
import { readState } from './state-file.ts';
import type { Filed } from '../domain/folder-owner.ts';
import type { TodoList, TodoReader } from './ports/todo-reader.ts';
import type { RunNotes, RunSummary, SourceRun } from './sync-site.ts';
import { writeReport } from './sync-site.ts';
import { clearAttempt, gaveUpNotes, givenUpNotes, heldAttempts, isGivenUp, nextAttempt, recordAttempt } from '../domain/retry-ledger.ts';
import { dayOfRun } from '../domain/retry-policy.ts';
import { withGaveUp } from '../domain/report.ts';
import { notFound } from './graph-status.ts';
import { heldInPlace, letGo, putBack, setAside } from './put-aside.ts';
import { recordAll } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';
import type { SetAside, WriteDown } from './put-aside.ts';

// The kind of this source, in the run it answers with and in its dry run.
const KIND = 'todo' as const;

export const TODO_STATE_FILE = '.sync-state.json';

export type SyncTodoDeps = {
  readonly reader: TodoReader;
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
  readonly lastRun?: string;
};

// No size cap and no concurrency question worth asking about the bytes: a task is a few hundred
// characters of text with no attachment hanging off it. The window is still honoured, because it is
// the operator's one lever over how hard a run leans on the machine.
// `recordChanges` takes the row of each task the run adds, changes or removes, before the state
// save that holds the task.
// `gone` says that the listing of the lists no longer holds this one.
export type SyncTodoInput = RunFiles & {
  readonly list: TodoList & Filed;
  readonly gone?: boolean;
  readonly dryRun: boolean;
  readonly concurrency: number;
};

export type SyncTodo = (input: SyncTodoInput) => Promise<Result<SourceRun, StepError>>;

const EMPTY: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

const failed = (step: string, cause: string, message: string): Result<never, StepError> => ({ ok: false, error: { step, cause, message } });

// `folder` is the one of the copy that the list has, when its name does not say it.
export const todoRoot = (kbRoot: string, { name, folder = todoRootName(name) }: Pick<TodoList, 'name'> & Filed): string => `${kbRoot}/${folder}`;

// A state this code cannot use is left where it is and started over in memory, never written back over: the documents
// on disk are the valuable half, and a run that cannot use its own notes should re-file them rather than delete what
// it cannot account for.
const loadState = async (deps: SyncTodoDeps, path: string, list: TodoList): Promise<Result<TodoState, StepError>> => {
  const held = await readState(deps.files, path, parseTodoState, ({ message }) => deps.logger.warn('todo-state.unreadable', { list: list.id, cause: message }));
  if (!held.ok) return held;
  // The list travels in from the run: one made again under the same name takes over the folder.
  return ok(held.value === undefined ? emptyTodoState(list.id, list.name) : { ...held.value, source: { kind: 'todo', id: list.id, name: list.name } });
};

type Done = {
  readonly apply: (state: TodoState) => TodoState;
  readonly counted: Partial<RunSummary>;
  readonly notes: Partial<RunNotes>;
  readonly rows?: ReadonlyArray<Change>;
};

const itemOf = (deps: SyncTodoDeps, input: SyncTodoInput, id: string): ItemOf => ({ sourceKind: 'todo', source: input.list.name, key: id, kbRoot: deps.kbRoot });

// Where the note a task had went under the archive, when it went there.
const archivedFrom = (aside: SetAside, file: string | undefined): string | undefined => aside.moved.find((move) => move.from === file)?.to;

// The version a task had before this write, set aside under the day of the run so the knowledge base
// keeps it, whether the task stays at its path or a new due day moved it. Put back when the write fails.
const setAsideBefore = async (deps: SyncTodoDeps, before: TaskRecord | undefined): Promise<SetAside> => {
  const aside = await setAside(deps, before === undefined ? [] : [before.file]);
  for (const missed of aside.failed) deps.logger.warn('supersede.failed', { path: missed.path, cause: missed.error.kind });
  return aside;
};

const NOTHING_ASIDE: SetAside = { moved: [], failed: [] };

type Roots = { readonly root: string };

// A write that did not happen: the version before goes back where it was, and the task is tried
// again on the next run, three runs in all.
const notWritten = async (deps: SyncTodoDeps, state: TodoState, task: TodoTask, aside: SetAside, reason: string): Promise<Done> => {
  for (const missed of await putBack(deps, aside)) deps.logger.warn('restore.failed', { path: missed.path, cause: missed.error.kind });
  const attempt = nextAttempt(state.retry?.[task.id], task.lastModified, task.title, reason, dayOfRun(deps.clock.nowIso()));
  // Out of tries now: named under its own heading, not as a failure the next run will try again.
  const notes = isGivenUp(attempt, task.lastModified) ? {} : { failed: [{ path: task.title, reason }] };
  return { apply: (carried) => ({ ...carried, retry: recordAttempt(carried.retry, task.id, attempt) }), counted: { failed: 1 }, notes };
};

// The marks of the note before, as its row compares them. To Do moves the time of a task with each change,
// so another due day at the same time is not a new due day: an earlier run read it wrong, and the note
// only goes to its right place.
const marksBefore = (before: TaskRecord, task: TodoTask): Marks | undefined =>
  before.marks === undefined || before.lastModified !== task.lastModified ? before.marks : { ...before.marks, due: task.due };

// A version before that would not move aside, held open most often, would be lost to a write at its
// own path, so the task waits for a run that can move it.
const writeOne = async (deps: SyncTodoDeps, input: SyncTodoInput, state: TodoState, planned: PlannedTask): Promise<Done> => {
  const { task, file } = planned;
  if (task.unread !== undefined) return notWritten(deps, state, task, NOTHING_ASIDE, `some of its steps or links could not be read: ${task.unread.reason}`);
  const before = state.tasks[task.id];
  const aside = await setAsideBefore(deps, before);
  const held = sameIgnoringCase(before?.file ?? '', file) ? await heldInPlace(deps, aside) : undefined;
  if (held !== undefined) return notWritten(deps, state, task, aside, held);
  const written = await deps.files.writeText(file, renderTaskDocument({ task, list: input.list.name, listId: input.list.id, syncedAt: deps.clock.nowIso() }));
  if (!written.ok) {
    deps.logger.warn('todo-task.failed', { task: task.id, cause: written.error.kind });
    return notWritten(deps, state, task, aside, written.error.message);
  }
  // Landed: a file of the version before that would not move is no longer the task's.
  await letGo(deps, aside);
  const record: TaskRecord = { file, lastModified: task.lastModified, title: task.title, marks: taskMarks(task) };
  const row = writtenChange({
    item: itemOf(deps, input, task.id),
    before: before === undefined ? undefined : { file: before.file, version: before.lastModified, marks: marksBefore(before, task) },
    after: { file, version: task.lastModified, marks: record.marks },
    when: task.lastModified,
    archived: archivedFrom(aside, before?.file),
  });
  return {
    // The age goes with the record: a run killed later must not find this note wrong again.
    apply: (carried) => withAge({ ...withTask(carried, task.id, record), retry: clearAttempt(carried.retry, task.id) }, task.id, todoAge(task)),
    counted: { converted: 1 },
    notes: {},
    rows: row === undefined ? [] : [row],
  };
};

// A task the list no longer holds. Named in the report by its title, which is the only thing left to
// call it once the source has stopped answering for its id.
const archiveGone = async (deps: SyncTodoDeps, input: SyncTodoInput, gone: { readonly id: string; readonly record: TaskRecord }): Promise<Done> => {
  const aside = await setAside(deps, [gone.record.file]);
  await letGo(deps, aside);
  for (const missed of aside.failed) deps.logger.warn('archive.failed', { path: missed.path, cause: missed.error.kind });
  return {
    apply: (carried) => withoutTask(carried, gone.id),
    counted: { archived: 1 },
    notes: { archived: [{ path: gone.record.title, reason: 'no longer in the list' }] },
    rows: [removedChange(itemOf(deps, input, gone.id), gone.record.file, archivedFrom(aside, gone.record.file))],
  };
};

// Only the three a task run can produce. Nothing here converts a file, skips one for its size, or
// gives up on one after three tries, so the other counters are carried rather than added to.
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
  readonly state: TodoState;
  // The ledger as the run found it: an item out of tries since then is one this run gave up on.
  readonly before: TodoState['retry'];
  readonly rows: ReadonlyArray<Change>;
};

const save = async (deps: SyncTodoDeps, input: SyncTodoInput, path: string, progressing: Progressing): Promise<Result<Progressing, StepError>> => {
  const notes = withGaveUp(progressing.notes, gaveUpNotes(progressing.before, progressing.state.retry));
  const recorded = await recordAll(input, progressing.rows, { kind: KIND, source: input.list.name, notes });
  if (!recorded.ok) return recorded;
  const written = await deps.files.writeText(path, serializeTodoState({ ...progressing.state, lastRun: deps.clock.nowIso() }));
  return written.ok ? ok({ ...progressing, rows: [] }) : failed('saveState', written.error.kind, written.error.message);
};

const fold = (carried: Progressing, results: ReadonlyArray<Done>): Progressing => ({
  summary: counted(carried.summary, results),
  notes: noted(carried.notes, results),
  state: results.reduce((state, done) => done.apply(state), carried.state),
  before: carried.before,
  rows: [...carried.rows, ...results.flatMap((done) => done.rows ?? [])],
});

// What the list no longer holds leaves the ledger as it leaves the disk: a task deleted after it was
// given up on would otherwise be named as failed in every report for good.
const holding = (progressing: Progressing, tasks: ReadonlyArray<TodoTask>): Progressing => ({
  ...progressing,
  state: { ...progressing.state, retry: heldAttempts(progressing.state.retry, new Set(tasks.map((task) => task.id))) },
});

const writeWindow = async (deps: SyncTodoDeps, input: SyncTodoInput, state: TodoState, window: ReadonlyArray<PlannedTask>): Promise<ReadonlyArray<Done>> =>
  Promise.all(
    window.map((planned) => {
      deps.progress.begin(planned.task.title);
      return writeOne(deps, input, state, planned).then((done) => {
        deps.progress.step(planned.task.title);
        return done;
      });
    })
  );

const write = async (
  deps: SyncTodoDeps,
  input: SyncTodoInput,
  roots: Roots,
  carried: Progressing,
  planned: ReadonlyArray<PlannedTask>
): Promise<Result<Progressing, StepError>> => {
  let progressing = carried;
  for (let at = 0; at < planned.length; at += input.concurrency) {
    const results = await writeWindow(deps, input, progressing.state, planned.slice(at, at + input.concurrency));
    const saved = await save(deps, input, `${roots.root}/${TODO_STATE_FILE}`, fold(progressing, results));
    if (!saved.ok) return saved;
    progressing = saved.value;
  }
  return ok(progressing);
};

// The list as a reader works through it, made from what the run holds. A page that will not write is
// logged and leaves the run standing: the tasks themselves already landed.
const writeIndex = async (deps: SyncTodoDeps, input: SyncTodoInput, roots: Roots, tasks: ReadonlyArray<TodoTask>, state: TodoState): Promise<void> => {
  const path = `${roots.root}/${INDEX_FILE}`;
  const written = await deps.files.writeText(path, todoIndexPage(input.list.name, roots.root, tasks, state));
  if (!written.ok) deps.logger.warn('index.failed', { path, cause: written.error.kind });
};

const sweep = async (deps: SyncTodoDeps, input: SyncTodoInput, roots: Roots, state: TodoState, tasks: ReadonlyArray<TodoTask>): Promise<Result<SourceRun, StepError>> => {
  const work = todoWorklist(roots.root, state, tasks, deps.pathBudget, dayOfRun(deps.clock.nowIso()));
  deps.progress.start(work.write.length, input.list.name);
  const written = await write(deps, input, roots, { summary: EMPTY, notes: NO_NOTES, state, before: state.retry, rows: [] }, work.write);
  deps.progress.done();
  if (!written.ok) return written;
  const gone = await Promise.all(work.archive.map((entry) => archiveGone(deps, input, entry)));
  const held = holding(fold(written.value, gone), tasks);
  // The age of each task listed, written or not, so a prune can tell when a done task was completed.
  const done = { ...held, state: { ...held.state, ages: agesOf(tasks, todoAge) } };
  // Saved once at the end as well as per window, so a run that found nothing to write still stamps
  // its own file: without it the state carried the date of the last run that happened to find work,
  // and the run report called the list stale on the strength of that.
  const saved = await save(deps, input, `${roots.root}/${TODO_STATE_FILE}`, done);
  if (!saved.ok) return saved;
  await writeIndex(deps, input, roots, tasks, done.state);
  const notes = withGaveUp({ ...done.notes, givenUp: givenUpNotes(done.state.retry) }, gaveUpNotes(state.retry, done.state.retry));
  await writeReport(deps, input, roots.root, input.list.name, done.summary, notes);
  return ok({ id: input.list.id, kind: KIND, source: input.list.name, summary: done.summary, notes });
};

// To Do is read whole each run, so a task a prune deleted is listed again each run: one the state does
// not hold that a prune would delete now stays out. A task opened again, or completed again later, comes
// back.
const pruned = (state: TodoState, task: TodoTask): boolean => {
  const moment = prunedTodo(task);
  return state.tasks[task.id] === undefined && prunedAway(state.prunedBefore, moment.age, moment.live);
};

// A list that the listing no longer holds and that Graph does not find holds no task any more, so its
// notes go under the archive as those of a deleted task do. Either sign alone can be a passing fault.
const tasksOf = async (deps: SyncTodoDeps, input: SyncTodoInput): ReturnType<TodoReader['tasks']> => {
  const listed = await deps.reader.tasks(input.list.id);
  return !listed.ok && input.gone === true && notFound(listed.error) ? ok([]) : listed;
};

export const createSyncTodo =
  (run: SyncTodoDeps): SyncTodo =>
  async (input) => {
    const roots: Roots = { root: todoRoot(run.kbRoot, input.list) };
    const held = await loadState(run, `${roots.root}/${TODO_STATE_FILE}`, input.list);
    if (!held.ok) return held;
    const loaded = held.value;
    const deps: SyncTodoDeps = { ...run, lastRun: loaded.lastRun };
    const listed = await tasksOf(deps, input);
    if (!listed.ok) return refusedStep('listTasks', listed.error);
    const tasks = listed.value.filter((task) => !pruned(loaded, task));
    if (input.dryRun) {
      const work = todoWorklist(roots.root, loaded, tasks, deps.pathBudget, dayOfRun(deps.clock.nowIso()));
      return ok({ id: input.list.id, kind: KIND, source: input.list.name, summary: { ...EMPTY, queued: work.write.length }, notes: NO_NOTES });
    }
    return sweep(deps, input, roots, { ...loaded, version: TODO_STATE_VERSION }, tasks);
  };
