import type { ReportEntry } from './report.ts';
import { MAX_CONVERSION_ATTEMPTS, NOT_BY_DAY, askedOn, dueAgain } from './retry-policy.ts';

// One item a sync could not finish: how many runs have tried it, the version of the item those runs
// tried, what the report calls it, and why the last try failed. A version the source has moved past
// is a different thing to fail on, so its count starts over. The libraries and the inboxes keep
// ledgers of their own, shaped by what they hold; this one serves the sources whose items are whole
// documents written from one read.
// `runs` counts the runs in a row that failed, whatever the version, when they are more than `attempts`.
// `asked` is the day of the last try of an item out of tries. `place` is the id of the channel of a post,
// since the name of a channel can change; an entry of version 0.3.0 has none, and `searched` are
// the ids of the channels that were read from their start for it and do not hold it, and `searchRefused` is the
// day of the last such read that was refused, for each channel. `refused` counts the runs in a row that the source refused, from the second one on.
export type Attempt = {
  readonly attempts: number;
  readonly version: string;
  readonly name: string;
  readonly reason: string;
  readonly refused?: number;
  readonly asked?: string;
  readonly runs?: number;
  readonly place?: string;
  readonly searched?: ReadonlyArray<string>;
  // The days on which each refusal was one that does not pass by itself.
  readonly refusedOn?: ReadonlyArray<string>;
  readonly searchRefused?: Readonly<Record<string, string>>;
};

// Absent when nothing failed, so a state that never failed reads as it did before the ledger.
export type Attempts = Readonly<Record<string, Attempt>>;

export const nextAttempt = (known: Attempt | undefined, version: string, name: string, reason: string, today?: string): Attempt => {
  const attempts = known === undefined || known.version !== version ? 1 : known.attempts + 1;
  const runs = runsOf(known) + 1;
  return { attempts, version, name, reason, ...askedOn(attempts, today), ...(runs > attempts ? { runs } : {}) };
};

const runsOf = (attempt: Attempt | undefined): number => attempt?.runs ?? attempt?.attempts ?? 0;

const FINAL_DAYS = 3;

// A try with the days that met a lasting refusal, kept over a try that met another one. After the third
// day the item is out of tries, and no later day asks for it.
export const withRefusedDays = (known: Attempt | undefined, attempt: Attempt, refusedToday: string | undefined): Attempt => {
  const before = known?.version === attempt.version ? (known.refusedOn ?? []) : [];
  const refusedOn = refusedToday === undefined || before.includes(refusedToday) ? before : [...before, refusedToday];
  if (refusedOn.length === 0) return attempt;
  return refusedOn.length < FINAL_DAYS ? { ...attempt, refusedOn } : { ...attempt, attempts: Math.max(attempt.attempts, MAX_CONVERSION_ATTEMPTS), asked: NOT_BY_DAY, refusedOn };
};

const outOfTries = (attempt: Attempt): boolean => attempt.attempts >= MAX_CONVERSION_ATTEMPTS;

// The cursor of a source waits three runs for an item, whatever happens to its version in them. After that the
// item is asked for by its entry here, so one item that never comes does not have all others read again
// on every run.
export const cursorWaited = (attempt: Attempt | undefined): boolean => runsOf(attempt) >= MAX_CONVERSION_ATTEMPTS;

// Whether an item that failed in this run still holds the cursor back.
export const holdsCursor = (before: Attempts | undefined, after: Attempts | undefined): boolean =>
  Object.entries(after ?? {}).some(([id, attempt]) => attempt !== before?.[id] && !cursorWaited(before?.[id]));

// Out of tries at this version: left alone until the source changes the item.
export const isGivenUp = (attempt: Attempt | undefined, version: string): boolean => attempt !== undefined && attempt.version === version && outOfTries(attempt);

// The day of the last try of an item out of tries at this version, to order the last tries by.
export const lastAsked = (attempt: Attempt | undefined, version: string): string | undefined => (isGivenUp(attempt, version) ? attempt?.asked : undefined);

// Left alone by the run of this day: given up on, and asked for already today, or one that no later
// try can bring.
export const isLeftAlone = (attempt: Attempt | undefined, version: string, today: string | undefined): boolean =>
  attempt !== undefined && isGivenUp(attempt, version) && (today === undefined || !dueAgain(attempt, today));

// What a run asks for although the source may not name it: what has tries left, and what was given up
// on and not asked for today.
export const dueAttempts = (ledger: Attempts | undefined, today: string): ReadonlyArray<string> =>
  Object.entries(ledger ?? {})
    .filter(([, attempt]) => !outOfTries(attempt) || dueAgain(attempt, today))
    .map(([id]) => id);

export const recordAttempt = (ledger: Attempts | undefined, id: string, attempt: Attempt): Attempts => ({ ...ledger, [id]: attempt });

export const clearAttempt = (ledger: Attempts | undefined, id: string): Attempts | undefined => {
  const kept = Object.entries(ledger ?? {}).filter(([key]) => key !== id);
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
};

// The ledger as it was when nothing in it goes, so a run that forgot nothing changes nothing.
const keptWhere = (ledger: Attempts | undefined, keep: (id: string) => boolean): Attempts | undefined => {
  const kept = Object.entries(ledger ?? {}).filter(([id]) => keep(id));
  if (kept.length === Object.keys(ledger ?? {}).length) return ledger;
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
};

// An item the source no longer holds has nothing left to try. Kept, one given up on would be named in
// every report for good, as failed on an item nobody can fix. A source read whole keeps the entries of
// what it holds; one read as changes forgets what the changes say is gone.
export const heldAttempts = (ledger: Attempts | undefined, held: ReadonlySet<string>): Attempts | undefined => keptWhere(ledger, (id) => held.has(id));

export const forgetAttempts = (ledger: Attempts | undefined, gone: ReadonlyArray<string>): Attempts | undefined => keptWhere(ledger, (id) => !gone.includes(id));

const noteOf = (attempt: Attempt): ReportEntry => ({ path: attempt.name, reason: attempt.reason });

// Every item out of tries, for the report of the whole run, which names them on every run.
export const givenUpNotes = (ledger: Attempts | undefined): ReadonlyArray<ReportEntry> =>
  Object.values(ledger ?? {})
    .filter(outOfTries)
    .map(noteOf);

// The items this run gave up on, for the source's own report, which names an item once, and again on
// each day that asked for it in vain.
export const gaveUpNotes = (before: Attempts | undefined, after: Attempts | undefined): ReadonlyArray<ReportEntry> =>
  Object.entries(after ?? {})
    .filter(([id, attempt]) => outOfTries(attempt) && (!isGivenUp(before?.[id], attempt.version) || before?.[id]?.asked !== attempt.asked))
    .map(([, attempt]) => noteOf(attempt));

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

// What an entry has only in some cases, each kept when it is what it should be.
const partsOf = ({ refused, asked, runs, place, searched, refusedOn, searchRefused }: Readonly<Record<string, unknown>>): Partial<Attempt> => ({
  ...(typeof refused === 'number' ? { refused } : {}),
  ...(typeof asked === 'string' ? { asked } : {}),
  ...(typeof runs === 'number' ? { runs } : {}),
  ...(typeof place === 'string' ? { place } : {}),
  ...(Array.isArray(searched) ? { searched: searched.filter((id) => typeof id === 'string') } : {}),
  ...(Array.isArray(refusedOn) ? { refusedOn: refusedOn.filter((day) => typeof day === 'string') } : {}),
  ...(isRecord(searchRefused)
    ? { searchRefused: Object.fromEntries(Object.entries(searchRefused).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) }
    : {}),
});

const attemptOf = (raw: unknown): Attempt | undefined => {
  if (!isRecord(raw)) return undefined;
  const { attempts, version, name, reason } = raw;
  if (typeof attempts !== 'number' || typeof version !== 'string' || typeof name !== 'string' || typeof reason !== 'string') return undefined;
  return { attempts, version, name, reason, ...partsOf(raw) };
};

// Read back trusting only what is whole: an entry missing a field is dropped, and the item is tried
// again as though it had never failed.
export const parseAttempts = (raw: unknown): Attempts | undefined => {
  if (!isRecord(raw)) return undefined;
  const kept = Object.entries(raw).flatMap(([id, entry]) => {
    const attempt = attemptOf(entry);
    return attempt === undefined ? [] : [[id, attempt] as const];
  });
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
};

// Something read on every run whatever the ledger says, a profile or a section listing, has no
// version to tell an edit by, so its runs are counted under this one.
export const UNREAD = 'unread';

export type Unread = { readonly id: string; readonly name: string; readonly reason: string };

// `tried` counts the reads this run made and lost, the one that gives up included, as a library
// counts the conversion that gives up; `failed` names those still worth another run.
export type TriedReads = { readonly retry: Attempts | undefined; readonly tried: number; readonly failed: ReadonlyArray<ReportEntry> };

// What a run that reads these things whole does with the ledger: what it read again leaves the
// ledger, and what it could not read is counted. After three runs an item is given up on, and its
// count stays where it is, so the state does not change from run to run. With a day, one asked for
// again on a later day counts as tried on that day.
export const triedReads = (retry: Attempts | undefined, readAgain: ReadonlyArray<string>, unread: ReadonlyArray<Unread>, today?: string): TriedReads => {
  const cleared = readAgain.filter((id) => retry?.[id]?.version === UNREAD).reduce(clearAttempt, retry);
  const fresh = unread
    .filter((entry) => !isLeftAlone(cleared?.[entry.id], UNREAD, today))
    .map((entry) => ({ entry, attempt: nextAttempt(cleared?.[entry.id], UNREAD, entry.name, entry.reason, today) }));
  return {
    retry: fresh.reduce<Attempts | undefined>((ledger, { entry, attempt }) => recordAttempt(ledger, entry.id, attempt), cleared),
    tried: fresh.length,
    failed: fresh.filter(({ attempt }) => !isGivenUp(attempt, UNREAD)).map(({ entry }) => ({ path: entry.name, reason: entry.reason })),
  };
};
