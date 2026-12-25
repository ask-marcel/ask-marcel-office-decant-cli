import { isBefore, widens } from './sync-window.ts';
import { compareText } from './utilities/compare-text.ts';

// What a source state keeps of its prunes. `prunedBefore` is the limit day of the last prune: a read
// of the whole source skips each unit that the state does not hold and that a prune would delete now
// against that day, so a pruned unit comes back only with a cause. `pruneOwed` is the files of the units
// the last prune took out of the state and did not delete yet: a prune killed after its state save
// leaves them, and the next prune deletes them. Both are absent from a state that was never pruned.
// `ages` keeps, for each item, what its age is read from: the end of an event, the end of a series
// (`none` for a rule with no end, `numbered` for a count of occurrences), the day a task was completed,
// and whether a task repeats. Kept beside the records, by the id of the item, so a record keeps its shape.
// `reachedBack` keeps, for each part of the source that is not read back to an earlier day yet, the day that
// took the mark away, empty for everything. A prune made after that is not undone for the same day.
export type ItemAge = { readonly end?: string; readonly seriesEnd?: string; readonly completed?: string; readonly repeats?: true };

export type PruneMark = {
  readonly prunedBefore?: string;
  readonly pruneOwed?: ReadonlyArray<string>;
  readonly ages?: Readonly<Record<string, ItemAge>>;
  readonly reachedBack?: Readonly<Record<string, string>>;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export const pruneMarkOf = (raw: unknown): PruneMark => {
  if (!isRecord(raw)) return {};
  const before = raw['prunedBefore'];
  const owed = raw['pruneOwed'];
  const ages = raw['ages'];
  const reached = raw['reachedBack'];
  return {
    ...(typeof before === 'string' ? { prunedBefore: before } : {}),
    ...(Array.isArray(owed) ? { pruneOwed: owed.filter((path): path is string => typeof path === 'string') } : {}),
    ...(isRecord(ages) ? { ages: Object.fromEntries(Object.entries(ages).flatMap(([id, age]) => (isRecord(age) ? [[id, ageOf(age)] as const] : []))) } : {}),
    ...(isRecord(reached) ? { reachedBack: Object.fromEntries(Object.entries(reached).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) } : {}),
  };
};

const textOf = (raw: Record<string, unknown>, key: string): { readonly [key: string]: string } => (typeof raw[key] === 'string' ? { [key]: raw[key] } : {});

const ageOf = (raw: Record<string, unknown>): ItemAge => ({
  ...textOf(raw, 'end'),
  ...textOf(raw, 'seriesEnd'),
  ...textOf(raw, 'completed'),
  ...(raw['repeats'] === true ? { repeats: true } : {}),
});

// The age of one item kept, in the order of the ids, so the state reads the same whatever order the
// items were written in.
export const withAge = <S extends PruneMark>(state: S, id: string, age: ItemAge): S => ({
  ...state,
  ages: Object.fromEntries(Object.entries({ ...state.ages, [id]: age }).toSorted(([left], [right]) => compareText(left, right))),
});

export const withoutAge = <S extends PruneMark>(state: S, id: string): S =>
  state.ages?.[id] === undefined ? state : { ...state, ages: Object.fromEntries(Object.entries(state.ages).filter(([held]) => held !== id)) };

// A state after a prune: its mark moves to the limit day of this prune, never back, and it owes these
// files. No file owed leaves no list.
export const withPruneMark = <S extends PruneMark>(state: S, limit: string, owed: ReadonlyArray<string>): S => {
  const kept = state.prunedBefore !== undefined && limit < state.prunedBefore ? state.prunedBefore : limit;
  return { ...state, prunedBefore: kept, pruneOwed: owed.length === 0 ? undefined : owed };
};

// A unit the state does not hold, read whole again, that a prune would delete now: not live, and its
// age moment before the mark.
export const prunedAway = (mark: string | undefined, age: string | undefined, live: boolean): boolean => mark !== undefined && !live && age !== undefined && isBefore(age, mark);

// A run that reaches further back than the cursors of the source, by a day given by hand, gets the old
// units again: the mark goes.
export const withoutPruneMark = <S extends PruneMark>(state: S): S => {
  return { ...state, prunedBefore: undefined };
};

// The day each part of a source was read back to, by the id of the part.
export type Reaches = Readonly<Record<string, string | undefined>>;

export const partsOf = (parts: Readonly<Record<string, { readonly since?: string }>>): Reaches => Object.fromEntries(Object.entries(parts).map(([id, part]) => [id, part.since]));

// The day that the runs reach back to, or none for everything.
export type KeptReach = { readonly since: string | undefined };

type Noted<S> = { readonly state: S; readonly further: boolean };

// The state with this day for each part that is not read back to it yet, and without the day of a part that is.
const noted = <S extends PruneMark>(state: S, parts: Reaches, since: string | undefined): Noted<S> => {
  const day = since ?? '';
  const before = state.reachedBack ?? {};
  const wider = Object.keys(parts).filter((id) => widens(parts[id], since));
  const further = wider.filter((id) => before[id] === undefined || day < before[id]);
  const kept = Object.entries(before).filter(([id]) => !(id in parts) || wider.includes(id));
  if (further.length === 0 && kept.length === Object.keys(before).length) return { state, further: false };
  const days = Object.fromEntries([...kept, ...further.map((id) => [id, day] as const)]);
  return { state: { ...state, reachedBack: Object.keys(days).length === 0 ? undefined : days }, further: further.length > 0 };
};

// The mark goes one time for each part and each earlier day. A part that Microsoft refuses, or whose cursor
// waits for an item, is not read back to that day for many runs, and the units of a prune made in between
// would come back in each of them.
export const reachingBack = <S extends PruneMark>(state: S, parts: Reaches, since: string | undefined): S => {
  const reached = noted(state, parts, since);
  return reached.further ? withoutPruneMark(reached.state) : reached.state;
};

// A prune notes the day that is kept when it is made. No run may have come to the source since a person gave that
// day: Microsoft refused its first request, or the run stopped before it. The next run that does come would else
// take the day for a new one and undo this prune.
export const withReachNoted = <S extends PruneMark>(state: S, parts: Reaches, reach: KeptReach | undefined): S =>
  reach === undefined ? state : noted(state, parts, reach.since).state;
