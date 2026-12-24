import type { Change } from './change-row.ts';
import { relativeTo } from './index-page.ts';
import { linkDestination } from './markdown-link.ts';
import type { PlanTask } from './planner.ts';
import type { PruneUnit } from './prune-mail.ts';
import type { ItemAge } from './prune-mark.ts';
import { keepKey } from './prune-rule.ts';
import type { UnitFacts } from './prune-rule.ts';
import type { Attempts } from './retry-ledger.ts';
import type { TodoTask } from './todo-task.ts';
import { compareText } from './utilities/compare-text.ts';

const COMPLETED = 'completed';

// A task as a source records it: its note, the version it was written at, and its marks.
type TaskRecordLike = { readonly file: string; readonly lastModified?: string; readonly marks?: Readonly<Partial<Record<string, string>>> };

// What a To Do or Planner state keeps of the age of a task: the day it was completed, and whether it
// repeats.
export const todoAge = (task: TodoTask): ItemAge => ({ ...(task.completed.length > 0 ? { completed: task.completed } : {}), ...(task.repeats === true ? { repeats: true } : {}) });

export const planAge = (task: PlanTask): ItemAge => (task.completed.length > 0 ? { completed: task.completed } : {});

// The ages of every task listed this run, and no others.
export const agesOf = <T extends { readonly id: string }>(tasks: ReadonlyArray<T>, age: (task: T) => ItemAge): Readonly<Record<string, ItemAge>> =>
  Object.fromEntries(tasks.map((task) => [task.id, age(task)] as const).toSorted(([left], [right]) => compareText(left, right)));

type Done = (record: TaskRecordLike) => boolean | undefined;

// A task is live while it is not done or while it repeats; done, it is aged by the day it was completed.
// A record with no marks, or a done task with no day, has an age ask-marcel-office-sync cannot tell.
const factsOf = (key: string, record: TaskRecordLike, age: ItemAge | undefined, done: Done): UnitFacts => {
  const finished = done(record);
  if (finished === undefined) return { key, unknown: 'state not known' };
  if (age?.repeats === true) return { key, live: 'repeats', activity: record.lastModified };
  if (!finished) return { key, live: 'not completed', activity: record.lastModified };
  return age?.completed === undefined ? { key, unknown: 'date not known' } : { key, age: age.completed };
};

const todoDone: Done = (record) => (record.marks?.['status'] === undefined ? undefined : record.marks['status'] === COMPLETED);

const planDone: Done = (record) => (record.marks?.['status'] === undefined ? undefined : record.marks['status'] === '100');

export type TaskSource = { readonly sourceKind: 'todo' | 'plan'; readonly source: string; readonly kbRoot: string };

type Ages = Readonly<Record<string, ItemAge>>;

// A task owed another try can be open again, which its record does not know, so it stays.
const settledFacts = (key: string, record: TaskRecordLike, age: ItemAge | undefined, done: Done, owed: boolean): UnitFacts =>
  owed ? { key, unknown: 'state not known' } : factsOf(key, record, age, done);

const unitsOf = (where: TaskSource, tasks: Readonly<Record<string, TaskRecordLike>>, done: Done, ages: Ages | undefined, retry: Attempts | undefined): ReadonlyArray<PruneUnit> =>
  Object.entries(tasks).map(([id, record]) => {
    const path = relativeTo(where.kbRoot, record.file);
    const row: Change = { sourceKind: where.sourceKind, source: where.source, key: id, kind: 'pruned', what: [], who: 'unknown', path };
    return {
      facts: settledFacts(keepKey(where.sourceKind, where.source, id), record, ages?.[id], done, retry?.[id] !== undefined),
      note: path,
      files: [record.file],
      row,
      ageLabel: 'completed',
    };
  });

export const todoUnits = (where: TaskSource, tasks: Readonly<Record<string, TaskRecordLike>>, ages?: Ages, retry?: Attempts): ReadonlyArray<PruneUnit> =>
  unitsOf(where, tasks, todoDone, ages, retry);

export const planUnits = (where: TaskSource, tasks: Readonly<Record<string, TaskRecordLike>>, ages?: Ages, retry?: Attempts): ReadonlyArray<PruneUnit> =>
  unitsOf(where, tasks, planDone, ages, retry);

// What says whether a listed task that the state does not hold is one a prune deleted or would delete
// now: done, not repeating, and completed before the mark.
export const prunedTodo = (task: TodoTask): { readonly age?: string; readonly live: boolean } => ({
  live: task.status !== COMPLETED || task.repeats === true,
  age: task.completed,
});

export const prunedPlanTask = (task: PlanTask): { readonly age?: string; readonly live: boolean } => ({
  live: task.percentComplete < 100,
  age: task.completed,
});

// A page that lists notes, without each line that links to one of these. `links` are relative to the
// folder of the page, as the page writes them.
export const withoutLinesTo = (page: string, links: ReadonlyArray<string>): string => {
  const marks = links.map((link) => `](${linkDestination(link)})`);
  return page
    .split('\n')
    .filter((line) => !marks.some((mark) => line.includes(mark)))
    .join('\n');
};
