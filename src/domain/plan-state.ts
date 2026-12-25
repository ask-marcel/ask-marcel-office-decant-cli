import { contentMark, parseMarks } from './item-change.ts';
import type { Marks } from './item-change.ts';
import { CATEGORY_FOLDER } from './kb-category.ts';
import { freePath, safeRelPath, safeSegment } from './kb-path.ts';
import type { SafeRelPath } from './kb-path.ts';
import type { Bucket, Plan, PlanTask, TaskDetails } from './planner.ts';
import type { Result } from './result.ts';
import { err, ok } from './result.ts';
import { parseAttempts } from './retry-ledger.ts';
import type { Attempts } from './retry-ledger.ts';
import { pruneMarkOf } from './prune-mark.ts';
import type { PruneMark } from './prune-mark.ts';
import { parsePlanNames } from './plan-names.ts';
import type { PlanNames } from './plan-names.ts';
import { dayBefore } from './zoned-day.ts';

export const PLAN_STATE_VERSION = 1;

// A plan's own folder, under the heading the picker offered it under.
export const planRootName = (title: string): SafeRelPath => safeRelPath([CATEGORY_FOLDER.plan, title]);

// One task already written: the file, the fingerprint of the card and its details it was made
// from, and the title left to call it by once the plan no longer has it. `marks` are what a change
// row compares; a task written before the rows has none, and its note has no ids yet. `unnamed` are the
// people the note shows by id, and `unlabelled` says that it was written without the labels of the card,
// because the read of those names was refused.
export type TaskRecord = {
  readonly file: string;
  readonly fingerprint: string;
  readonly title: string;
  readonly marks?: Marks;
  readonly unnamed?: ReadonlyArray<string>;
  readonly unlabelled?: true;
};

// What a change row of a task compares: its progress, its due day, its bucket, and the rest of what
// its note shows. Its place in the order of its bucket is not on the note.
export const planTaskMarks = (task: PlanTask, details: TaskDetails, labels: ReadonlyArray<string>): Marks => ({
  status: String(task.percentComplete),
  due: task.due,
  bucket: task.bucketId,
  content: contentMark([task.title, task.priority, task.start, task.assigneeIds, labels, task.createdBy, details.description, details.checklist, details.references]),
});

// Whether the note of a task that did not change in Planner shows a day read wrong. An earlier version cut
// each day out of the UTC text, which can give the day before. The start day is kept in the content mark
// alone, so the mark of the day before tells it: any other difference there is not about a day.
export const showsWrongDay = (state: PlanState, task: PlanTask, marksOf: (task: PlanTask) => Marks): boolean => {
  const marks = state.tasks[task.id]?.marks;
  const completed = state.ages?.[task.id]?.completed;
  if (marks?.['due'] !== task.due || (completed !== undefined && completed !== task.completed)) return true;
  const start = dayBefore(task.start);
  return start !== undefined && marks?.['content'] === marksOf({ ...task, start })['content'];
};

// The plan travels whole in its own state, so `update` can reach it without listing every plan
// again, the way a notebook does.
export type PlanState = {
  readonly version: typeof PLAN_STATE_VERSION;
  readonly source: { readonly kind: 'plan'; readonly id: string; readonly name: string };
  readonly plan: Plan;
  readonly lastRun: string;
  readonly tasks: Readonly<Record<string, TaskRecord>>;
  // The tasks whose details could not be read or whose page could not be written, by task id, three
  // runs at most on the same version, and the names that could not be read.
  readonly retry?: Attempts;
  // The names of its people and its labels, for a run whose read of them is refused. Absent from a state
  // of version 0.3.0.
  readonly names?: PlanNames;
  // What the board on disk still lacks, for the next run to draw it again: the names of the labels, or all of
  // it, when the disk refused it. `unmended` is one that a one-time repair had to draw.
  readonly board?: BoardLack;
} & PruneMark;

const BOARD_LACKS = ['unlabelled', 'unwritten', 'unmended'] as const;

export type BoardLack = (typeof BOARD_LACKS)[number];

export type PlanStateError = { readonly kind: 'malformed'; readonly message: string };

export const emptyPlanState = (plan: Plan): PlanState => ({
  version: PLAN_STATE_VERSION,
  source: { kind: 'plan', id: plan.id, name: plan.title },
  plan,
  lastRun: '',
  tasks: {},
});

export const serializePlanState = (state: PlanState): string => `${JSON.stringify(state, undefined, 2)}\n`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const readString = (record: Record<string, unknown>, key: string): string | undefined => {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
};

const recordOf = (entry: Record<string, unknown>): TaskRecord => {
  const marks = parseMarks(entry['marks']);
  const unnamed = Array.isArray(entry['unnamed']) ? entry['unnamed'].filter((id) => typeof id === 'string') : [];
  return {
    file: readString(entry, 'file') ?? '',
    fingerprint: readString(entry, 'fingerprint') ?? '',
    title: readString(entry, 'title') ?? '',
    ...(marks === undefined ? {} : { marks }),
    ...(unnamed.length === 0 ? {} : { unnamed }),
    ...(entry['unlabelled'] === true ? { unlabelled: true } : {}),
  };
};

const tasksOf = (raw: unknown): Readonly<Record<string, TaskRecord>> => {
  if (!isRecord(raw)) return {};
  return Object.fromEntries(Object.entries(raw).flatMap(([key, entry]) => (isRecord(entry) ? [[key, recordOf(entry)] as const] : [])));
};

// The plan as it was recorded, falling back to the source line for what the record leaves out.
const planOf = (raw: Record<string, unknown>, source: Record<string, unknown>): Plan => {
  const held = isRecord(raw['plan']) ? raw['plan'] : {};
  const id = readString(held, 'id') ?? readString(source, 'id') ?? '';
  return { id, title: readString(held, 'title') ?? readString(source, 'name') ?? id, groupId: readString(held, 'groupId') ?? '' };
};

export const parsePlanState = (raw: unknown): Result<PlanState, PlanStateError> => {
  if (!isRecord(raw)) return err({ kind: 'malformed', message: 'state is not an object' });
  const source = raw['source'];
  if (!isRecord(source) || readString(source, 'kind') !== 'plan') return err({ kind: 'malformed', message: 'state is not a plan' });
  if (raw['version'] !== PLAN_STATE_VERSION) return err({ kind: 'malformed', message: `state is version ${String(raw['version'])}, not ${PLAN_STATE_VERSION}` });
  const plan = planOf(raw, source);
  return ok({
    version: PLAN_STATE_VERSION,
    source: { kind: 'plan', id: plan.id, name: plan.title },
    plan,
    lastRun: readString(raw, 'lastRun') ?? '',
    tasks: tasksOf(raw['tasks']),
    retry: parseAttempts(raw['retry']),
    names: parsePlanNames(raw['names']),
    board: BOARD_LACKS.find((lack) => lack === raw['board']),
    ...pruneMarkOf(raw),
  });
};

export const withTask = (state: PlanState, id: string, record: TaskRecord): PlanState => ({ ...state, tasks: { ...state.tasks, [id]: record } });

export const withoutTask = (state: PlanState, id: string): PlanState => ({ ...state, tasks: Object.fromEntries(Object.entries(state.tasks).filter(([held]) => held !== id)) });

// Whatever the ledger holds that the plan no longer lists, which is put aside.
export const goneTasks = (state: PlanState, present: ReadonlyArray<PlanTask>): ReadonlyArray<{ readonly id: string; readonly record: TaskRecord }> => {
  const listed = new Set(present.map((task) => task.id));
  return Object.entries(state.tasks).flatMap(([id, record]) => (listed.has(id) ? [] : [{ id, record }]));
};

export type PlannedTask = { readonly task: PlanTask; readonly bucket: string; readonly file: string };

const MARKDOWN = '.md';

// A task whose bucket the plan no longer lists, which Planner does not normally leave behind but
// a listing read a moment apart from the buckets can.
const NO_BUCKET = '_no bucket';

// Where each task about to be written goes: under its bucket, named by its title. Two tasks can
// share a title in one bucket; the second takes a suffix from its own id. A file another task's
// record holds is taken even when that task is placed in this run too: its old page is put aside
// only once its own write lands, which can come after a namesake's write to the same path. A task's
// own page never stands in its way.
export const planTaskFiles = (root: string, tasks: ReadonlyArray<PlanTask>, buckets: ReadonlyArray<Bucket>, state: PlanState, budget?: number): ReadonlyArray<PlannedTask> => {
  const names = new Map(buckets.map((bucket) => [bucket.id, bucket.name] as const));
  const taken = new Set(Object.values(state.tasks).map((record) => record.file));
  const planned: PlannedTask[] = [];
  for (const task of tasks) {
    const bucket = names.get(task.bucketId) ?? '';
    const folder = `${root}/${safeSegment(bucket.length === 0 ? NO_BUCKET : bucket)}`;
    const file = freePath(folder, `${safeSegment(task.title)}${MARKDOWN}`, task.id, taken, state.tasks[task.id]?.file, budget);
    taken.add(file);
    planned.push({ task, bucket, file });
  }
  return planned;
};
