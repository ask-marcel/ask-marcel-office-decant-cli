import type { LabelNames } from './planner.ts';

// What a plan calls the people on its cards and its labels, as the last read that answered said. A card
// holds a person by id and a label by key, so a read refused later is answered from here.
export type PlanNames = { readonly people: Readonly<Record<string, string>>; readonly labels?: Readonly<Record<string, string>> };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const textsOf = (raw: Record<string, unknown>): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));

export const parsePlanNames = (raw: unknown): PlanNames | undefined => {
  if (!isRecord(raw)) return undefined;
  const { people, labels } = raw;
  return { people: isRecord(people) ? textsOf(people) : {}, ...(isRecord(labels) ? { labels: textsOf(labels) } : {}) };
};

// Maps, because the ids and the keys come from Graph.
export const peopleHeld = (names: PlanNames | undefined): ReadonlyMap<string, string> => new Map(Object.entries(names?.people ?? {}));

export const labelsHeld = (names: PlanNames | undefined): LabelNames | undefined => (names?.labels === undefined ? undefined : new Map(Object.entries(names.labels)));

export const planNames = (people: ReadonlyMap<string, string>, labels: LabelNames | undefined): PlanNames => ({
  people: Object.fromEntries([...people].toSorted(([left], [right]) => (left < right ? -1 : 1))),
  ...(labels === undefined ? {} : { labels: Object.fromEntries(labels) }),
});
