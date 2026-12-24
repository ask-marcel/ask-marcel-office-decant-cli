import type { Result } from './result.ts';
import { err, ok } from './result.ts';
import { parseJson } from './utilities/parse-json.ts';
import { isKnownZone } from './zoned-day.ts';

// What a knowledge base keeps beside it for the runs after: how far back they reach, and the zone
// they count their days in.
export const SETTINGS_FILE = '.sync-settings.json';

// How far back a run reaches: everything, or what happened on or after one day. Asked once, on the
// first run that has work to do, and kept beside the knowledge base, so every run after reaches back
// to the same place without anyone repeating it; `--since` is the one way to move it.
export const ALL = 'all';

// What a person is told a reach looks like, wherever they typed one that is not.
export const SINCE_SHAPE = 'a day like 2026-01-31, or all';

export type SinceError = { readonly kind: 'bad-since' };

// A real day, not only its shape: 2025-02-30 has the shape and names no day. Read back through the
// date it parses to, so a day the calendar does not have, a month past twelve, or a moment rather
// than a day all come back as something other than what was typed.
const isDay = (text: string): boolean => {
  const at = Date.parse(text);
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === text;
};

export const parseSince = (text: string): Result<string, SinceError> => {
  const since = text.toLowerCase();
  return since === ALL || isDay(since) ? ok(since) : err({ kind: 'bad-since' });
};

// A reach kept as a count of days, not as a day: each run starts that many days before its own
// today, so a knowledge base kept up to date each hour keeps a window that moves with the calendar.
export type DaysBack = { readonly days: number };

// What a knowledge base keeps: a day, all, or a count of days.
export type Reach = string | DaysBack;

// A hundred years, past the start of any mailbox.
const MAX_DAYS = 36_500;

export const SINCE_DAYS_SHAPE = `a whole number of days from 0 to ${MAX_DAYS}`;

// What the picker tells a person who must answer with a reach.
export const REACH_SHAPE = 'a day like 2026-01-31, a number of days like 7, or all';

const isDayCount = (count: unknown): count is number => typeof count === 'number' && Number.isInteger(count) && count >= 0 && count <= MAX_DAYS;

// Digits only: a sign, a decimal point, an exponent or a space is not a count somebody typed.
export const parseSinceDays = (text: string): Result<number, SinceError> => {
  const count = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  return isDayCount(count) ? ok(count) : err({ kind: 'bad-since' });
};

// No day has only digits, so a count and a day cannot be read one for the other.
export const parseReach = (text: string): Result<Reach, SinceError> => {
  const count = parseSinceDays(text);
  return count.ok ? ok({ days: count.value }) : parseSince(text);
};

const DAY_MS = 86_400_000;

// The day a reach starts on, for a run whose own day is `today`. Counted on the UTC calendar, which
// has no change of hour, so a count of days is always that many days.
export const startDay = (reach: Reach, today: string): string => (typeof reach === 'string' ? reach : new Date(Date.parse(today) - reach.days * DAY_MS).toISOString().slice(0, 10));

// The day a source is handed, or none for everything: the shape each source takes its window in. No
// reach named at all is everything too.
export const dayOf = (since: string | undefined): string | undefined => (since === ALL ? undefined : since);

// Whether something last touched at `moment` falls before the day. Compared as text, which is exact
// for Graph's UTC timestamps: `2024-12-31T23:59:59Z` sorts before `2025-01-01` and
// `2025-01-01T00:00:00Z` after it, so the day is counted in UTC, as the mailbox always counted it.
// No day reaches everything, and nothing sorts before the empty string; neither does a thing with no
// time at all, which is kept, since nothing says it is old.
export const isBefore = (moment: string, day: string | undefined): boolean => moment !== '' && moment < (day ?? '');

// Whether a run reaching back to `day` reaches further than the one a cursor was taken under. A
// delta reports only what changed after its cursor, so what a narrower run passed over never comes
// back through it: the cursor is dropped and the source read again from the start. A cursor with no
// day recorded was taken reaching everything, which nothing can widen.
export const widens = (recorded: string | undefined, day: string | undefined): boolean => recorded !== undefined && (day === undefined || day < recorded);

// Whether a run reaching back to `day` reaches less far than the one a cursor was taken under. A
// cursor with no day recorded was taken reaching everything, which any day narrows.
export const narrows = (recorded: string | undefined, day: string | undefined): boolean => day !== undefined && (recorded === undefined || recorded < day);

// What a cursor read out and a whole read say together: one entry per id, the whole read's where both
// have it, since it is the later of the two. What only the cursor saw, a deletion, stays.
export const latestById = <T extends { readonly id: string }>(items: ReadonlyArray<T>): ReadonlyArray<T> => [...new Map(items.map((item) => [item.id, item])).values()];

// The zone goes beside the reach, so every run counts its days where the first one did: a run from
// a laptop in another country would otherwise file the same day's mail under a second folder.
// A count of days goes under its own name, so a file with `since` stays what it always was.
export const serializeSettings = (reach: Reach, timezone?: string): string => {
  const kept = typeof reach === 'string' ? { since: reach, timezone } : { sinceDays: reach.days, timezone };
  return `${JSON.stringify(kept, undefined, 2)}\n`;
};

const keptField = (text: string, field: string): unknown => {
  const raw = parseJson(text);
  return raw.ok && typeof raw.value === 'object' && raw.value !== null ? Object.entries(raw.value).find(([key]) => key === field)?.[1] : undefined;
};

// Refused rather than read as everything: a day mistyped by hand would otherwise sync the whole
// history on the next `update`, which is the one thing the day was set to stop.
export const parseSettings = (text: string): Result<Reach, SinceError> => {
  const since = keptField(text, 'since');
  if (typeof since === 'string') return parseSince(since);
  const days = keptField(text, 'sinceDays');
  return isDayCount(days) ? ok({ days }) : err({ kind: 'bad-since' });
};

// The choice of every To Do list, kept beside the reach so each update takes the lists made since too.
const TODO_LISTS = 'todoLists';

export const keepsAllTodoLists = (text: string): boolean => keptField(text, TODO_LISTS) === ALL;

// The note that this knowledge base was told that no plain update takes the people directory, so it is
// said one time.
const PEOPLE_UPDATE = 'peopleUpdate';
const BY_ORDER = 'by-order';

export const knowsPeopleByOrder = (text: string): boolean => keptField(text, PEOPLE_UPDATE) === BY_ORDER;

// Whether a settings file names a reach at all, right or wrong. One that keeps only another choice names
// none, and reads as no reach kept.
export const namesReach = (text: string): boolean => keptField(text, 'since') !== undefined || keptField(text, 'sinceDays') !== undefined;

// The settings with one more choice, and every other key as it was.
const withChoice = (text: string | undefined, choice: Readonly<Record<string, string>>): string => {
  const raw = parseJson(text ?? '{}');
  return `${JSON.stringify({ ...(raw.ok && typeof raw.value === 'object' ? raw.value : {}), ...choice }, undefined, 2)}\n`;
};

export const withAllTodoLists = (text: string | undefined): string => withChoice(text, { [TODO_LISTS]: ALL });

export const withPeopleByOrder = (text: string | undefined): string => withChoice(text, { [PEOPLE_UPDATE]: BY_ORDER });

// Whether a settings file keeps a choice and no reach: made by a run that was told none, so the reach is
// still to be asked for, and the file is no broken one.
export const keepsOnlyChoices = (text: string): boolean => !namesReach(text) && (keepsAllTodoLists(text) || knowsPeopleByOrder(text));

// The zone that the settings name, as it stands there, when it is not one this machine knows. Nothing when
// they name none.
export const unknownKeptZone = (text: string): string | undefined => {
  const zone = keptField(text, 'timezone');
  return zone === undefined || parseKeptZone(text) !== undefined ? undefined : JSON.stringify(zone);
};

// Read leniently, unlike the reach: a zone that is missing, mistyped or unknown to this machine is
// none, and the run counts in the zone it would have used anyway.
export const parseKeptZone = (text: string): string | undefined => {
  const raw = parseJson(text);
  const zone = raw.ok && typeof raw.value === 'object' && raw.value !== null && 'timezone' in raw.value ? raw.value.timezone : undefined;
  return typeof zone === 'string' && isKnownZone(zone) ? zone : undefined;
};
