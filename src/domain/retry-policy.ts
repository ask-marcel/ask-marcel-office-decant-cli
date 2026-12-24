import { sameVersion } from './drive-item.ts';
import type { DriveItem } from './drive-item.ts';
import { compareText } from './utilities/compare-text.ts';

// One document the source handed over and this tool could not turn into anything, kept whole so the
// next run can convert it without asking Graph for it again. The version it failed at is the item's
// own (`sameVersion`): a document edited since is a different thing to have failed on, and starts its
// count over. Without this record a failure disappears, because the cursor moved on when it was swept and
// a delta only ever reports what changed since.
export type RetryEntry = {
  readonly item: DriveItem;
  readonly attempts: number;
  readonly reason: string;
  readonly asked?: string;
};

export type RetryLedger = Readonly<Record<string, RetryEntry>>;

// Three runs, then the document is left alone rather than costing a call a night for good. It stays
// in the ledger so the report can keep naming it: a file given up on quietly is the thing this whole
// mechanism exists to prevent. Shared with the mailbox, whose threads are tried the same number of
// times, and with the report heading that names the number, so the three cannot drift apart.
export const MAX_CONVERSION_ATTEMPTS = 3;

// What can pass by itself: Microsoft is busy or does not answer, a sign-in lapsed, the disk refused a
// write. A reason starts with its kind, or holds it after what was lost: `the pictures could not be
// read: transient: Graph is busy`.
const PASSING_READ = /(?:^|: )(?:throttled|transient|auth): /;
const PASSING_WRITE = /(?:^|: )write-failed(?:: |$)/;

// How the message of an error starts when the file came and its content could not be converted: a damaged
// file. It says nothing of Microsoft, and the same file can say it on every day.
export const NOT_CONVERTED = 'the file arrived, but it could not be converted: ';

// What a file landed without, when the source refused it. Slides that Microsoft 365 does not render are
// no such part: they stay so, and the text of the document says it.
const REFUSED_PART = /: (?:throttled|transient|auth|permanent): /;

export const lacksRefusedPart = (lost: string): boolean => REFUSED_PART.test(lost);

// The list of the files of a message was refused: which files it has is not known, so one of them can still
// arrive. These reasons hold no kind.
const UNLISTED = /^could not list what it /;

const BUSY_READ = new RegExp(`(?:^|: )(?:throttled|transient): (?!${NOT_CONVERTED})`);

export const canPass = (reason: string): boolean => PASSING_READ.test(reason) || PASSING_WRITE.test(reason) || UNLISTED.test(reason);

// Microsoft is busy or does not answer, by the kind of an error and by a reason that holds the kind.
export const isBusyKind = (kind: string): boolean => kind === 'throttled' || kind === 'transient';

export const isBusy = (reason: string): boolean => BUSY_READ.test(reason);

// An item out of tries that can still arrive is asked for once a day, so nothing is lost for good to a
// day on which Microsoft did not answer. `asked` is the day of its last try. An entry of version 0.3.0
// has none: it is asked for when its reason says that the read could pass.
export const dueAgain = (entry: { readonly reason: string; readonly asked?: string }, today: string): boolean =>
  entry.asked === undefined ? PASSING_READ.test(entry.reason) : entry.asked < today;

// The work of a run in its order, with what is out of tries at the end, the longest waiting first: a run
// whose tries end early goes on in the next one with the items it did not reach. `askedOf` gives the day of
// the last try of an item out of tries, and nothing for any other.
export const lastTriesLast = <T>(work: ReadonlyArray<T>, askedOf: (item: T) => string | undefined): ReadonlyArray<T> =>
  work.toSorted((left, right) => compareText(askedOf(left) ?? '', askedOf(right) ?? ''));
// The day given to an item out of tries that no later day asks for again: it waits for a change.
export const NOT_BY_DAY = '9999-12-31';

// The day a run counts its tries on, in UTC as every moment of a run is.
export const dayOfRun = (nowIso: string): string => nowIso.slice(0, 10);

// The day kept with a try that failed: only once an item is out of tries.
export const askedOn = (attempts: number, today: string | undefined): { readonly asked?: string } =>
  today === undefined || attempts < MAX_CONVERSION_ATTEMPTS ? {} : { asked: today };

export const givenUp = (entry: RetryEntry): boolean => entry.attempts >= MAX_CONVERSION_ATTEMPTS;

export const nextFailure = (known: RetryEntry | undefined, item: DriveItem, reason: string, today?: string): RetryEntry => {
  const attempts = known === undefined || !sameVersion(known.item, item) ? 1 : known.attempts + 1;
  return { item, attempts, reason, ...askedOn(attempts, canPass(reason) ? today : undefined) };
};

const failedAgain = (entry: RetryEntry, item: DriveItem): boolean => item.kind !== 'deleted' && sameVersion(entry.item, item) && item.path === entry.item.path;

// The sweep's word is the current one for what it changed: a document it returned edited, renamed or
// deleted is decided now, from the version the source holds today, and has no older failure left to
// answer for. One it returned at the version that failed keeps its entry: a whole read lists every
// document, changed or not, and a document that failed, or landed without a part of it, is still
// owed what the entry stands for, its tries counted on.
export const forgetSwept = (retry: RetryLedger, items: ReadonlyArray<DriveItem>): RetryLedger => {
  const swept = new Map(items.map((item) => [item.id, item]));
  return Object.fromEntries(
    Object.entries(retry).filter(([id, entry]) => {
      const item = swept.get(id);
      return item === undefined || failedAgain(entry, item);
    })
  );
};
