import type { CalendarEvent } from './calendar-event.ts';
import { contentMark, parseMarks } from './item-change.ts';
import type { Marks } from './item-change.ts';
import { freePath, safeSegment } from './kb-path.ts';
import { stringList } from './mail-state.ts';
import { againOf } from './repair-mark.ts';
import type { Mark } from './repair-mark.ts';
import type { Result } from './result.ts';
import { err, ok } from './result.ts';
import { compareText } from './utilities/compare-text.ts';
import { dayIn, markedDayIn } from './zoned-day.ts';
import { parseAttempts } from './retry-ledger.ts';
import { pruneMarkOf } from './prune-mark.ts';
import type { PruneMark } from './prune-mark.ts';
import type { Attempts } from './retry-ledger.ts';

export const CALENDAR_STATE_VERSION = 1;

// One source, the way the mailbox is one: there is one calendar, and it stands beside the mailbox
// in the picker rather than under a heading it would be the only thing under.
export const CALENDAR_ID = 'calendar';
export const CALENDAR_NAME = 'Calendar';

// One event already written. `outputs` is the document and every attachment beside it, which is
// what moves aside when the event is refiled under a later day or deleted; `lastModified` is what
// a re-read delta is compared against; `subject` is what is left to call it by once it is gone.
// `owed` says that an attachment failed when this version was written, so the event is written again
// while it holds this version, three runs in all. Absent, the event owes nothing.
export type EventRecord = {
  readonly file: string;
  readonly lastModified: string;
  readonly subject: string;
  readonly outputs: ReadonlyArray<string>;
  readonly owed?: true;
  // A repair of what an older version left writes this again, and did not yet. It counts only while the event is owed, and
  // the record of a written note has none.
  readonly again?: Mark;
  // What the note says of its series, as it was written. Absent from an event of no series, and from
  // one written before notes linked their series.
  readonly series?: SeriesNote;
  // What a change row compares. An event written before the rows has none, and its note has no ids.
  readonly marks?: Marks;
};

// What a change row of an event compares: its times, whether it is cancelled, my answer, and the rest
// of what its note shows.
export const eventMarks = (event: CalendarEvent): Marks => ({
  time: `${event.start} ${event.end} ${String(event.allDay)}`,
  status: event.cancelled ? 'cancelled' : '',
  response: event.response,
  content: contentMark([event.subject, event.body, event.location, event.organizer, event.attendees, event.joinUrl, event.recurrence, event.categories, event.hasAttachments]),
});

// The master an exception belongs to and the note of the master it linked to, or the notes of the
// exceptions a series master listed.
export type SeriesNote = { readonly master?: string; readonly linked?: string; readonly exceptions?: ReadonlyArray<string> };

export type CalendarState = {
  readonly version: typeof CALENDAR_STATE_VERSION;
  readonly source: { readonly kind: 'calendar'; readonly id: typeof CALENDAR_ID; readonly name: typeof CALENDAR_NAME };
  readonly lastRun: string;
  readonly deltaLink?: string;
  // The day the cursor was taken reaching back to, absent when it reached everything. A run reaching
  // further back than this reads the delta whole again. A file written before this reached everything.
  readonly since?: string;
  readonly events: Readonly<Record<string, EventRecord>>;
  // The events that could not be fetched or written, by event id, three runs at most on the same
  // version.
  readonly retry?: Attempts;
  // The events whose whole list of files is still to be read: version 0.3.0 read only the first page of
  // it. A file with neither this nor `wholeLists` is of that version, and each event with a file counts.
  readonly unlisted?: ReadonlyArray<string>;
} & PruneMark;

export type CalendarStateError = { readonly kind: 'malformed'; readonly message: string };

export const emptyCalendarState = (): CalendarState => ({
  version: CALENDAR_STATE_VERSION,
  source: { kind: 'calendar', id: CALENDAR_ID, name: CALENDAR_NAME },
  lastRun: '',
  events: {},
});

export const serializeCalendarState = ({ unlisted = [], ...state }: CalendarState): string =>
  `${JSON.stringify({ ...state, ...(unlisted.length > 0 ? { unlisted } : { wholeLists: true }) }, undefined, 2)}\n`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const readString = (record: Record<string, unknown>, key: string): string | undefined => {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
};

const seriesNoteOf = (raw: unknown): Pick<EventRecord, 'series'> => {
  if (!isRecord(raw)) return {};
  const master = readString(raw, 'master');
  const linked = readString(raw, 'linked');
  return {
    series: {
      ...(master === undefined ? {} : { master }),
      ...(linked === undefined ? {} : { linked }),
      ...(Array.isArray(raw['exceptions']) ? { exceptions: stringList(raw['exceptions']) } : {}),
    },
  };
};

const recordOf = (entry: Record<string, unknown>): EventRecord => {
  const marks = parseMarks(entry['marks']);
  return {
    file: readString(entry, 'file') ?? '',
    lastModified: readString(entry, 'lastModified') ?? '',
    subject: readString(entry, 'subject') ?? '',
    outputs: stringList(entry['outputs']),
    ...(entry['owed'] === true ? { owed: true, ...againOf(entry) } : {}),
    ...seriesNoteOf(entry['series']),
    ...(marks === undefined ? {} : { marks }),
  };
};

const eventsOf = (raw: unknown): Readonly<Record<string, EventRecord>> => {
  if (!isRecord(raw)) return {};
  return Object.fromEntries(Object.entries(raw).flatMap(([key, entry]) => (isRecord(entry) ? [[key, recordOf(entry)] as const] : [])));
};

// The files an event holds, past its own note.
export const filesOfEvent = (record: EventRecord): ReadonlyArray<string> => record.outputs.filter((path) => path !== record.file);

const unlistedOf = (raw: Readonly<Record<string, unknown>>, events: CalendarState['events']): Pick<CalendarState, 'unlisted'> => {
  if (raw['wholeLists'] === true) return {};
  const holding = Object.entries(events).flatMap(([id, record]) => (filesOfEvent(record).length > 0 ? [id] : []));
  const unlisted = Array.isArray(raw['unlisted']) ? stringList(raw['unlisted']) : holding;
  return unlisted.length > 0 ? { unlisted } : {};
};

export const parseCalendarState = (raw: unknown): Result<CalendarState, CalendarStateError> => {
  if (!isRecord(raw)) return err({ kind: 'malformed', message: 'state is not an object' });
  const source = raw['source'];
  if (!isRecord(source) || readString(source, 'kind') !== 'calendar') return err({ kind: 'malformed', message: 'state is not the calendar' });
  if (raw['version'] !== CALENDAR_STATE_VERSION) return err({ kind: 'malformed', message: `state is version ${String(raw['version'])}, not ${CALENDAR_STATE_VERSION}` });
  const deltaLink = readString(raw, 'deltaLink');
  const events = eventsOf(raw['events']);
  return ok({
    ...emptyCalendarState(),
    lastRun: readString(raw, 'lastRun') ?? '',
    ...(deltaLink === undefined ? {} : { deltaLink }),
    since: readString(raw, 'since'),
    events,
    retry: parseAttempts(raw['retry']),
    ...unlistedOf(raw, events),
    ...pruneMarkOf(raw),
  });
};

export const withCursor = (state: CalendarState, deltaLink: string | undefined): CalendarState => ({ ...state, ...(deltaLink === undefined ? {} : { deltaLink }) });

export const withEvent = (state: CalendarState, id: string, record: EventRecord): CalendarState => ({ ...state, events: { ...state.events, [id]: record } });

export const withoutEvent = (state: CalendarState, id: string): CalendarState => ({
  ...state,
  events: Object.fromEntries(Object.entries(state.events).filter(([held]) => held !== id)),
});

const MARKDOWN = '.md';

// The name of an event for a person, in its note and in the reports: its subject, or its id when it has none.
export const eventName = (event: CalendarEvent): string => (event.subject.length > 0 ? event.subject : `event ${event.id}`);

// The day an event starts: an all-day event stands for a day, any other begins at a moment.
export const eventDay = (event: CalendarEvent, zone: string): string => (event.allDay ? markedDayIn(event.start, zone) : dayIn(event.start, zone));

// Where an event goes: under the day it starts, counted where the calendar lives, named by its
// subject. Two events can share a subject and a day (a standup and its exception, two calls named
// alike); the second takes a suffix from its own id, the way a document sharing a name in one
// library does. `taken` is every path some other event holds, on disk or planned this run, and
// `own` is the file the event already has.
export const eventFileFor = (root: string, event: CalendarEvent, zone: string, taken: ReadonlySet<string>, own?: string, budget?: number): string => {
  const name = `${safeSegment(eventName(event))}${MARKDOWN}`;
  return freePath(`${root}/${eventDay(event, zone)}`, name, event.id, taken, own, budget);
};

// What an event's note links to, as the state holds its series now: a series master the notes of its
// exceptions, earliest day first, and an exception the note of its master, when the state holds it.
export type SeriesLinks = { readonly exceptions: ReadonlyArray<string>; readonly linked?: string };

export const seriesLinksOf = (state: CalendarState, id: string, master: string | undefined): SeriesLinks => {
  const exceptions = Object.entries(state.events)
    .filter(([held, record]) => held !== id && record.series?.master === id)
    .map(([, record]) => record.file)
    .toSorted(compareText);
  const linked = master === undefined ? undefined : state.events[master]?.file;
  return linked === undefined ? { exceptions } : { exceptions, linked };
};

const sameFiles = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean => left.length === right.length && left.every((file, at) => file === right[at]);

const saysNow = (state: CalendarState, id: string, series: SeriesNote): boolean => {
  const now = seriesLinksOf(state, id, series.master);
  return series.master === undefined ? sameFiles(now.exceptions, series.exceptions ?? []) : now.linked === series.linked;
};

// The events whose note no longer links to what the state holds: a series that gained or lost an
// exception, an exception whose master was written or refiled after it. An event of no series, or
// one written before notes linked their series, is none of them.
export const staleSeriesLinks = (state: CalendarState): ReadonlyArray<string> =>
  Object.entries(state.events).flatMap(([id, record]) => (record.series === undefined || saysNow(state, id, record.series) ? [] : [id]));
