import type { CalendarEvent } from './calendar-event.ts';
import type { CalendarState, EventRecord } from './calendar-state.ts';
import { CALENDAR_NAME } from './calendar-state.ts';
import { relativeTo } from './index-page.ts';
import type { PruneUnit } from './prune-mail.ts';
import type { ItemAge } from './prune-mark.ts';
import { keepKey } from './prune-rule.ts';
import type { UnitFacts } from './prune-rule.ts';
import { isGivenUp } from './retry-ledger.ts';

const DAY = 86_400_000;

// What a calendar state keeps of the age of an event when it writes it.
export const eventAge = (event: CalendarEvent): ItemAge => ({ end: event.end, seriesEnd: event.seriesEnd });

// The day after the last day of a series: its last occurrence ends on that day at the latest. A rule
// with a count of occurrences, or a day that does not read, has none.
const dayAfter = (day: string): string | undefined => {
  const at = Date.parse(day);
  return Number.isNaN(at) ? undefined : new Date(at + DAY).toISOString().slice(0, 10);
};

// The end of an event of no rule: kept with its age, or read from the times its marks compare. A record
// with no marks was written before ask-marcel-office-sync knew whether it was a series, so it has no end ask-marcel-office-sync trusts.
const endOf = (record: EventRecord, age: ItemAge | undefined): string | undefined => age?.end ?? record.marks?.['time']?.split(' ')[1];

const seriesFacts = (key: string, record: EventRecord, seriesEnd: string): UnitFacts => {
  if (seriesEnd === 'none') return { key, live: 'the series has no end', activity: record.lastModified };
  const after = dayAfter(seriesEnd);
  return after === undefined ? { key, unknown: 'date not known' } : { key, age: after };
};

// Whether an event waits for a write. One out of tries at the version of its record waits for a file of
// it alone, so its record knows its end.
const isOwed = (state: CalendarState, id: string, record: EventRecord): boolean => {
  const attempt = state.retry?.[id];
  return attempt !== undefined && !isGivenUp(attempt, record.lastModified);
};

// A series master is aged by the end of its rule, an exception and a single event by their own end.
// An exception of a live series with an old end goes: the table of the specification ages it by its
// own end alone. An event owed another try can have a new end that its record does not know, so it stays.
const factsOf = (state: CalendarState, id: string, record: EventRecord): UnitFacts => {
  const key = keepKey('calendar', CALENDAR_NAME, id);
  const age = state.ages?.[id];
  if (isOwed(state, id, record)) return { key, unknown: 'state not known' };
  if (age?.seriesEnd !== undefined) return seriesFacts(key, record, age.seriesEnd);
  if (record.series?.exceptions !== undefined) return { key, unknown: 'date not known' };
  const end = endOf(record, age);
  return end === undefined || end.length === 0 ? { key, unknown: 'date not known' } : { key, age: end };
};

export const calendarUnits = (state: CalendarState, kbRoot: string): ReadonlyArray<PruneUnit> =>
  Object.entries(state.events).map(([id, record]) => ({
    facts: factsOf(state, id, record),
    note: relativeTo(kbRoot, record.file),
    files: [...new Set([record.file, ...record.outputs])],
    row: { sourceKind: 'calendar', source: CALENDAR_NAME, key: id, kind: 'pruned', what: [], who: 'unknown', path: relativeTo(kbRoot, record.file) },
    ageLabel: 'ended',
  }));

// Whether an event that the state does not hold, read whole again, is one a prune deleted or would
// delete now: not a series with no end, a series with a count, or an event with no end.
export const eventAgeMoment = (event: CalendarEvent): { readonly age?: string; readonly live: boolean } => {
  if (event.seriesEnd === 'none') return { live: true };
  return { live: false, age: event.seriesEnd === undefined ? event.end : dayAfter(event.seriesEnd) };
};
