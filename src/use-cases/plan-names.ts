import { labelsHeld, peopleHeld } from '../domain/plan-names.ts';
import type { PlanState, TaskRecord } from '../domain/plan-state.ts';
import type { LabelNames, Plan, PlanTask } from '../domain/planner.ts';
import type { Result } from '../domain/result.ts';
import { UNREAD, isGivenUp, isLeftAlone, lastAsked } from '../domain/retry-ledger.ts';
import type { Unread } from '../domain/retry-ledger.ts';
import { isBusyKind, lastTriesLast } from '../domain/retry-policy.ts';
import { peekAt } from './peek-at.ts';
import { notFound } from './graph-status.ts';
import type { LastTries } from './last-tries.ts';
import { tried } from './last-tries.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { PlanReader, PlanReaderError } from './ports/plan-reader.ts';

// The names a plan gives its people and its labels, both read apart from the cards. A read refused is
// answered from the names of the last run; a name nobody ever read is shown by its id, or left out for a
// label, named as failed, and put right by the first run that can read it. A name refused in three runs is
// asked for once a day, with one question and no wait.

type NamesDeps = { readonly reader: PlanReader; readonly files: Files; readonly logger: Logger; readonly lastTries?: LastTries };

// `known` is false when no run could read the names, now or before. `reason` is there when this run asked for
// them in vain.
export type Labels = { readonly names: LabelNames; readonly known: boolean; readonly reason?: string };

const LABELS_KEY = 'labels';
const personKey = (id: string): string => `person:${id}`;

// The answer to one name, or nothing when it is out of tries and this run did not ask for it.
const askedFor = async <T>(
  deps: NamesDeps,
  state: PlanState,
  key: string,
  today: string,
  ask: () => Promise<Result<T, PlanReaderError>>
): Promise<Result<T, PlanReaderError> | undefined> => {
  const attempt = state.retry?.[key];
  if (isLeftAlone(attempt, UNREAD, today)) return undefined;
  return tried(deps.lastTries, isGivenUp(attempt, UNREAD), ask, (answer) => !answer.ok && isBusyKind(answer.error.kind));
};

// The names a plan gives its labels, read once a run.
export const labelsOfPlan = async (deps: NamesDeps, plan: Plan, state: PlanState, today: string): Promise<Labels> => {
  const read = await askedFor(deps, state, LABELS_KEY, today, async () => deps.reader.labelNames(plan.id));
  if (read === undefined) return { names: new Map(), known: false };
  if (read.ok) return { names: read.value, known: true };
  deps.logger.warn('labels.unnamed', { plan: plan.id, cause: read.error.kind });
  const held = labelsHeld(state.names);
  return held === undefined ? { names: new Map(), known: false, reason: `${read.error.kind}: ${read.error.message}` } : { names: held, known: true };
};

// `names` holds each person a run could name, now or before; `unnamed` each one still shown by id because
// the read was refused, with the reason, or with none when this run did not ask. A person Graph no longer has is in neither: the id is all there is.
export type People = { readonly names: ReadonlyMap<string, string>; readonly unnamed: ReadonlyMap<string, string | undefined> };

const inWindows = async (ids: ReadonlyArray<string>, size: number, each: (id: string) => Promise<void>): Promise<void> => {
  for (let at = 0; at < ids.length; at += size) await Promise.all(ids.slice(at, at + size).map(each));
};

// The people behind the assignee ids, each asked once a run.
export const peopleOfPlan = async (deps: NamesDeps, tasks: ReadonlyArray<PlanTask>, concurrency: number, state: PlanState, today: string): Promise<People> => {
  const held = peopleHeld(state.names);
  const names = new Map<string, string>();
  const unnamed = new Map<string, string | undefined>();
  // Those out of tries come last, the longest waiting first.
  const ids = lastTriesLast([...new Set(tasks.flatMap((task) => task.assigneeIds))], (id) => lastAsked(state.retry?.[personKey(id)], UNREAD));
  await inWindows(ids, concurrency, async (id) => {
    const read = await askedFor(deps, state, personKey(id), today, async () => deps.reader.userName(id));
    if (read === undefined) {
      unnamed.set(id, undefined);
      return;
    }
    const before = held.get(id);
    if (!read.ok) deps.logger.warn('assignee.unnamed', { user: id, cause: read.error.kind });
    if (read.ok) names.set(id, read.value);
    else if (before !== undefined) names.set(id, before);
    else if (!notFound(read.error)) unnamed.set(id, `${read.error.kind}: ${read.error.message}`);
  });
  return { names, unnamed };
};

// The names this run asked for in vain, for the ledger: one line for each person, under the first card that has
// them, and one for the labels when a card has any.
export const unreadNames = (plan: Plan, tasks: ReadonlyArray<PlanTask>, labels: Labels, people: People): ReadonlyArray<Unread> => [
  ...(labels.reason !== undefined && tasks.some((task) => task.labels.length > 0)
    ? [{ id: LABELS_KEY, name: plan.title, reason: `the names of its labels could not be read: ${labels.reason}` }]
    : []),
  ...[...people.unnamed].flatMap(([id, reason]) =>
    reason === undefined
      ? []
      : [
          {
            id: personKey(id),
            name: tasks.find((task) => task.assigneeIds.includes(id))?.title ?? plan.title,
            reason: `the name of a person on this card could not be read: ${reason}`,
          },
        ]
  ),
];

// The names that the plan still needs and nobody has read, asked for by this run or not: they stay in the
// ledger.
export const owedNames = (tasks: ReadonlyArray<PlanTask>, labels: Labels, people: People): ReadonlyArray<string> => [
  ...(!labels.known && tasks.some((task) => task.labels.length > 0) ? [LABELS_KEY] : []),
  ...[...people.unnamed.keys()].map(personKey),
];

// The names that were owed and are read now, which leave the ledger.
export const readNames = (labels: Labels, people: People): ReadonlyArray<string> => [...(labels.known ? [LABELS_KEY] : []), ...[...people.names.keys()].map(personKey)];

// Whether a note shows a person by an id that has a name now.
export const showsId = (record: TaskRecord | undefined, people: People): boolean => record?.unnamed?.some((id) => people.names.has(id)) === true;

const idsShown = async (files: Files, record: TaskRecord, ids: ReadonlyArray<string>): Promise<ReadonlyArray<string>> => {
  const note = await peekAt(files, record.file);
  if (note.ok) return ids.filter((id) => note.value.includes(id));
  return note.error.kind === 'not-found' ? [] : ids;
};

// A state from before the names were kept does not say which notes show an id: each note of a card with
// people is looked at, one time.
export const withIdsShown = async (deps: NamesDeps, state: PlanState, tasks: ReadonlyArray<PlanTask>): Promise<PlanState> => {
  if (state.names !== undefined) return state;
  const records = { ...state.tasks };
  for (const task of tasks) {
    const record = state.tasks[task.id];
    if (record === undefined || task.assigneeIds.length === 0) continue;
    const unnamed = await idsShown(deps.files, record, task.assigneeIds);
    if (unnamed.length > 0) records[task.id] = { ...record, unnamed };
  }
  return { ...state, tasks: records };
};

// Whether the board on disk shows a person by an id that has a name now.
export const boardShowsId = async (files: Files, board: string, people: People): Promise<boolean> => {
  const text = await peekAt(files, board);
  return text.ok && [...people.names].some(([id, name]) => name !== id && text.value.includes(id));
};
