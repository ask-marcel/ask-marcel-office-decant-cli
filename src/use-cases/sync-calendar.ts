import { relative as pathBetween } from 'node:path/posix';
import { renderEventAttachment, renderEventDocument } from '../domain/calendar-document.ts';
import type { EventAttachmentLink, RenderEventInput } from '../domain/calendar-document.ts';
import { AGENDA_FILE, agendaChanges, agendaEntries, agendaRange, agendaText, parseAgenda } from '../domain/agenda.ts';
import type { CalendarEvent, EventChange } from '../domain/calendar-event.ts';
import { isWorkbook, keepsOriginal } from '../domain/conversion-plan.ts';
import type { Change } from '../domain/change-row.ts';
import { removedChange, writtenChange } from '../domain/item-change.ts';
import type { ItemOf } from '../domain/item-change.ts';
import {
  CALENDAR_ID,
  CALENDAR_NAME,
  CALENDAR_STATE_VERSION,
  emptyCalendarState,
  eventDay,
  eventFileFor,
  eventMarks,
  eventName,
  filesOfEvent,
  parseCalendarState,
  serializeCalendarState,
  seriesLinksOf,
  staleSeriesLinks,
  withCursor,
  withEvent,
  withoutEvent,
} from '../domain/calendar-state.ts';
import type { CalendarState, EventRecord, SeriesLinks } from '../domain/calendar-state.ts';
import { attachmentFolder, attachmentName } from '../domain/event-files.ts';
import { markAfter, safeTextsIn } from '../domain/repair-mark.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import { widens } from '../domain/sync-window.ts';
import { eventAge, eventAgeMoment } from '../domain/prune-calendar.ts';
import { prunedAway, reachingBack, withAge, withoutAge } from '../domain/prune-mark.ts';
import { saveStateWith } from './paced-states.ts';
import type { SaveState } from './paced-states.ts';
import type { CalendarReader, CalendarReaderError, EventAttachment, EventsDelta } from './ports/calendar-reader.ts';
import type { Clock } from './ports/clock.ts';
import type { Repairs } from './repairs.ts';
import type { Files, FilesError } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { Progress } from './ports/progress.ts';
import type { StepError } from './ports/step-error.ts';
import { readState } from './state-file.ts';
import { refusedStep } from './refused-step.ts';
import type { RunNotes, RunSummary, SourceRun } from './sync-site.ts';
import { writeReport } from './sync-site.ts';
import {
  UNREAD,
  clearAttempt,
  dueAttempts,
  forgetAttempts,
  gaveUpNotes,
  givenUpNotes,
  holdsCursor,
  isGivenUp,
  isLeftAlone,
  lastAsked,
  nextAttempt,
  recordAttempt,
  triedReads,
} from '../domain/retry-ledger.ts';
import { besideTheNote, largeSheets } from '../domain/library-hints.ts';
import { partEntries, withGaveUp } from '../domain/report.ts';
import type { ReportEntry } from '../domain/report.ts';
import type { Attempts } from '../domain/retry-ledger.ts';
import { dayOfRun, isBusy, isBusyKind, lastTriesLast } from '../domain/retry-policy.ts';
import { tried } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import { expiredCursor, notFound } from './graph-status.ts';
import { letGo, setAside } from './put-aside.ts';
import type { WriteDown } from './put-aside.ts';
import { recordAll, recordRows } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';
import { countRepairedCards, notesToRepair } from './find-cut-cards.ts';
import { withWholeLists } from './find-cut-events.ts';
import { mendedRemark } from '../domain/mended-notes.ts';

// The kind of this source, in the run it answers with and in its dry run.
const KIND = 'calendar' as const;

export const CALENDAR_STATE_FILE = '.sync-state.json';

export type SyncCalendarDeps = {
  // How the one try a day of an item out of tries is made. Absent, it is made like any other.
  readonly lastTries?: LastTries;
  readonly reader: CalendarReader;
  readonly files: Files;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly progress: Progress;
  readonly kbRoot: string;
  // The zone the calendar's days are counted in, which is the mailbox's.
  readonly timezone: string;
  // How long a path may be as ask-marcel-office-sync writes it: Windows' limit less what stands in front of the
  // knowledge base on disk. Absent, names are not cut for length.
  readonly pathBudget?: number;
  // Where the files this sync lets go that would not move under the archive are written down, so a
  // later run moves them. Absent, such a file is only logged.
  readonly writeDown?: WriteDown;
  // Where the notes are named that a one-time repair writes again.
  readonly repairs?: Pick<Repairs, 'name' | 'isNamed' | 'safeText'>;
  readonly lastRun?: string;
  // Saves the record at once. Notes are written on the word of the save of what a run owes, so that one must not wait.
  readonly saveNow?: SaveState;
};

// `since` as the mailbox takes it: events starting before that day are listed by the delta and not
// written, and the cursor moves past them, because Outlook's delta cannot narrow by date.
// `recordChanges` takes the row of each event the run adds, changes or removes, before the state save
// that holds the event.
export type SyncCalendarInput = RunFiles & { readonly dryRun: boolean; readonly concurrency: number; readonly since?: string };

export type SyncCalendar = (input: SyncCalendarInput) => Promise<Result<SourceRun, StepError>>;

const EMPTY: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

const failed = (step: string, cause: string, message: string): Result<never, StepError> => ({ ok: false, error: { step, cause, message } });

export const calendarRoot = (kbRoot: string): string => `${kbRoot}/${CALENDAR_NAME}`;

const loadState = async (deps: SyncCalendarDeps): Promise<Result<CalendarState, StepError>> => {
  const held = await readState(deps.files, `${calendarRoot(deps.kbRoot)}/${CALENDAR_STATE_FILE}`, parseCalendarState, ({ message }) =>
    deps.logger.warn('calendar-state.unreadable', { cause: message })
  );
  return held.ok ? ok(held.value ?? emptyCalendarState()) : held;
};

type Done = {
  readonly apply: (state: CalendarState) => CalendarState;
  readonly counted: Partial<RunSummary>;
  readonly notes: Partial<RunNotes>;
  readonly rows?: ReadonlyArray<Change>;
  // Microsoft was busy or did not answer.
  readonly busy?: boolean;
};

const NOTHING: Done = { apply: (carried) => carried, counted: {}, notes: {} };

const itemOf = (deps: SyncCalendarDeps, id: string): ItemOf => ({ sourceKind: 'calendar', source: CALENDAR_NAME, key: id, kbRoot: deps.kbRoot });

// The file put aside, and where it went under the archive when it went there.
const moveAside = async (deps: SyncCalendarDeps, output: string, what: string): Promise<string | undefined> => {
  const aside = await setAside(deps, [output]);
  await letGo(deps, aside);
  for (const missed of aside.failed) deps.logger.warn(`${what}.failed`, { path: missed.path, cause: missed.error.kind });
  return aside.moved[0]?.to;
};

// Each file put aside, and where the note went under the archive when it went there.
const moveAllAside = async (deps: SyncCalendarDeps, outputs: ReadonlyArray<string>, note: string | undefined, what: string): Promise<string | undefined> => {
  let archived: string | undefined;
  for (const output of outputs) {
    const to = await moveAside(deps, output, what);
    if (output === note) archived = to;
  }
  return archived;
};

// A deleted event: what it wrote goes to the archive, and it is named in the report by its
// subject, the only thing left to call it by. Its tries go with it, written or not: one given up on
// would otherwise be named as failed in every report for good. A removal neither ledger held is
// nothing.
const archiveGone = async (deps: SyncCalendarDeps, state: CalendarState, id: string): Promise<Done> => {
  const record = state.events[id];
  const forget = (carried: CalendarState): CalendarState => ({ ...carried, retry: forgetAttempts(carried.retry, [id]) });
  if (record === undefined) return state.retry?.[id] === undefined ? NOTHING : { apply: forget, counted: {}, notes: {} };
  const archived = await moveAllAside(deps, record.outputs, record.file, 'archive');
  return {
    apply: (carried) => forget(withoutAge(withoutEvent(carried, id), id)),
    counted: { archived: 1 },
    notes: { archived: [{ path: record.subject, reason: 'deleted from the calendar' }] },
    rows: [removedChange(itemOf(deps, id), record.file, archived)],
  };
};

// The files an earlier version of the event wrote that this version did not write again: the copy
// under the day it used to start, an attachment it no longer carries. Put aside, never deleted. The
// answer is where the earlier note went, when it went.
const archiveSuperseded = async (deps: SyncCalendarDeps, before: EventRecord | undefined, after: ReadonlyArray<string>): Promise<string | undefined> =>
  moveAllAside(
    deps,
    (before?.outputs ?? []).filter((path) => !after.includes(path)),
    before?.file,
    'supersede'
  );

const MARKDOWN = '.md';

type Attached = {
  readonly links: ReadonlyArray<EventAttachmentLink>;
  readonly outputs: ReadonlyArray<string>;
  readonly failed: RunNotes['failed'];
  readonly skipped: RunNotes['skipped'];
  readonly busy?: boolean;
};

const NONE: Attached = { links: [], outputs: [], failed: [], skipped: [] };

// One attachment, written beside the event. One that fails for any reason but a picture the library
// will not render keeps the files the event held for it before, when it held them at these paths: the
// failure says nothing about them. A picture never had one.
type OneAttached = { readonly outputs: ReadonlyArray<string>; readonly failed?: ReportEntry; readonly skipped?: ReportEntry; readonly busy?: boolean };

// Where an attachment goes. The file itself has a name of its own and not that of its note: of two files
// with one name the second gets a number, and there the file has to keep its extension.
type Paths = { readonly note: string; readonly original: string };

// A Word file and a workbook are kept, for a note cannot hold all of them, and so is a CSV whose table is
// too large for a note: the same as on a mail.
const isKept = (attachment: EventAttachment, text: string): boolean => keepsOriginal(attachment.name) || isWorkbook(attachment.name) || largeSheets(text).length > 0;

type Original = { readonly path?: string; readonly failed?: ReportEntry };

const keepOriginal = async (deps: SyncCalendarDeps, path: string, named: string, bytes: Uint8Array | undefined, earlier: ReadonlyArray<string>): Promise<Original> => {
  if (bytes === undefined) return {};
  const written = await deps.files.writeBytes(path, bytes);
  if (written.ok) return { path };
  return { path: earlier.includes(path) ? path : undefined, failed: { path: named, reason: `the file could not be kept: ${written.error.message}` } };
};

const attachOne = async (deps: SyncCalendarDeps, event: CalendarEvent, attachment: EventAttachment, paths: Paths, earlier: ReadonlyArray<string>): Promise<OneAttached> => {
  const named = `${event.subject}/${attachment.name}`;
  let bytes: Uint8Array | undefined;
  const text = await deps.reader.attachmentMarkdown(event.id, attachment.id, (arrived) => {
    bytes = arrived;
  });
  const notWritten = (error: CalendarReaderError | FilesError, wrote: Original = {}): OneAttached => {
    const held = [paths.note, paths.original].filter((path) => earlier.includes(path) || path === wrote.path);
    const note = { path: named, reason: error.message };
    return error.kind === 'unrenderable' ? { outputs: [], skipped: note } : { outputs: held, failed: note, busy: isBusy(`${error.kind}: ${error.message}`) };
  };
  if (!text.ok) return notWritten(text.error);
  const original = isKept(attachment, text.value) ? await keepOriginal(deps, paths.original, named, bytes, earlier) : {};
  // The old file stays when the new one is refused, and so does its note: a new text beside it would say what it does not hold.
  const both = [paths.note, paths.original];
  if (original.failed !== undefined && both.every((path) => earlier.includes(path))) return { outputs: both, failed: original.failed };
  const document = renderEventAttachment({
    event,
    name: attachment.name,
    contentType: attachment.contentType,
    size: attachment.size,
    text: original.path === undefined ? text.value : besideTheNote(text.value),
    syncedAt: deps.clock.nowIso(),
    original: original.path === undefined ? undefined : `./${original.path.slice(original.path.lastIndexOf('/') + 1)}`,
  });
  const written = await deps.files.writeText(paths.note, document);
  if (!written.ok) return notWritten(written.error, original);
  const sheets = largeSheets(text.value);
  return {
    outputs: [paths.note, ...(original.path === undefined ? [] : [original.path])],
    failed: original.failed,
    skipped: sheets.length === 0 ? undefined : partEntries(named, { tooLarge: sheets })[0],
  };
};

// The attachment files the event held before, past its own note: all kept when the list will not
// read this run, since a list that said nothing says nothing of them either.
const earlierAttachments = (before: EventRecord | undefined): ReadonlyArray<string> => (before === undefined ? [] : filesOfEvent(before));

// Links to the notes kept when the list will not read, those in the folder the note links into, named
// by their file: the name the list would give is out of reach.
const keptLinks = (earlier: ReadonlyArray<string>, folder: string): ReadonlyArray<EventAttachmentLink> =>
  earlier
    .filter((path) => path.startsWith(`${folder}/`) && path.endsWith(MARKDOWN))
    .map((path) => {
      const name = path.slice(folder.length + 1);
      return { name: name.slice(0, -MARKDOWN.length), file: `${folder.slice(folder.lastIndexOf('/') + 1)}/${name}` };
    });

// Each has its note, and a Word file, a workbook and a large CSV also the file itself. There is no PDF the
// way a mail attachment has. One that gives no text, a picture or an archive, is left
// out and said to be, with the reason; one that fails for any other reason is a failure to try again. The event lands either way, without it.
const attachmentsOf = async (deps: SyncCalendarDeps, event: CalendarEvent, file: string, before: EventRecord | undefined): Promise<Attached> => {
  if (!event.hasAttachments) return NONE;
  const earlier = earlierAttachments(before);
  const listed = await deps.reader.attachments(event.id);
  const folder = attachmentFolder(file);
  if (!listed.ok) {
    const failed = [{ path: `${event.subject}/attachments`, reason: listed.error.message }];
    return { links: keptLinks(earlier, folder), outputs: earlier, failed, skipped: [], busy: isBusyKind(listed.error.kind) };
  }
  const taken = { notes: new Set<string>(), originals: new Set<string>() };
  const links: EventAttachmentLink[] = [];
  const outputs: string[] = [];
  const failures: ReportEntry[] = [];
  const leftOut: ReportEntry[] = [];
  let busy = false;
  for (const attachment of listed.value) {
    const name = attachmentName(attachment, taken.notes, folder, deps.pathBudget);
    const original = attachmentName(attachment, taken.originals, folder, deps.pathBudget, '');
    const one = await attachOne(deps, event, attachment, { note: `${folder}/${name}`, original: `${folder}/${original}` }, earlier);
    if (one.outputs.includes(`${folder}/${name}`)) {
      links.push({ name: attachment.name, file: `${folder.slice(folder.lastIndexOf('/') + 1)}/${name}` });
    }
    outputs.push(...one.outputs);
    if (one.failed !== undefined) failures.push(one.failed);
    busy ||= one.busy === true;
    if (one.skipped !== undefined) leftOut.push(one.skipped);
  }
  return { links, outputs, failed: failures, skipped: leftOut, busy };
};

// The files an event holds for its attachments, linked again as they are.
const reusedAttachments = (before: EventRecord, file: string): Attached => {
  const earlier = earlierAttachments(before);
  return { ...NONE, links: keptLinks(earlier, attachmentFolder(file)), outputs: earlier };
};

type Planned = { readonly event: CalendarEvent; readonly file: string };

// An event that landed with an attachment that failed is written again on the next run, three runs in
// all, as one that failed whole is: named as failed until it is out of tries, then once as given up.
type Owing = { readonly retry: (ledger: Attempts | undefined) => Attempts | undefined; readonly failed: ReadonlyArray<ReportEntry> };

const owingFor = (deps: SyncCalendarDeps, state: CalendarState, event: CalendarEvent, failed: ReadonlyArray<ReportEntry>): Owing => {
  const first = failed[0];
  if (first === undefined) return { retry: (ledger) => clearAttempt(ledger, event.id), failed };
  const attempt = nextAttempt(state.retry?.[event.id], event.lastModified, first.path, first.reason, dayOfRun(deps.clock.nowIso()));
  return { retry: (ledger) => recordAttempt(ledger, event.id, attempt), failed: isGivenUp(attempt, event.lastModified) ? [] : failed };
};

// The folder a note sits in, which is named for the day it is filed under.
const folderOf = (file: string): string => file.slice(0, file.lastIndexOf('/'));

const dayOfNote = (file: string): string => folderOf(file).slice(folderOf(file).lastIndexOf('/') + 1);

// What a link calls each note: the subject of its event, or for an event with no subject `event <id>`,
// as the note's own title says. Its file name can be cut to the path budget.
const noteNames = (state: CalendarState): ReadonlyMap<string, string> =>
  new Map(Object.entries(state.events).map(([id, record]) => [record.file, record.subject.length > 0 ? record.subject : `event ${id}`]));

// The other notes of its series an event's note links to, from its own folder: an exception the note
// of its series, by the series' subject, and a series those of its exceptions, by day and subject.
const seriesNotes = (state: CalendarState, file: string, links: SeriesLinks): Pick<RenderEventInput, 'series' | 'exceptions'> => {
  const names = noteNames(state);
  const nameOf = (note: string): string => names.get(note) ?? '';
  const from = folderOf(file);
  return {
    ...(links.linked === undefined ? {} : { series: { name: nameOf(links.linked), file: pathBetween(from, links.linked) } }),
    exceptions: links.exceptions.map((note) => ({ name: `${dayOfNote(note)} ${nameOf(note)}`, file: pathBetween(from, note) })),
  };
};

// What the note says of its series, kept on the record so a later run can tell when the state has
// moved on from it. An event of no series keeps nothing.
const seriesNoteFor = (event: CalendarEvent, links: SeriesLinks): Pick<EventRecord, 'series'> => {
  if (event.kind === 'seriesMaster') return { series: { exceptions: links.exceptions } };
  if (event.seriesMasterId === undefined) return {};
  return { series: { master: event.seriesMasterId, ...(links.linked === undefined ? {} : { linked: links.linked }) } };
};

const writeOne = async (deps: SyncCalendarDeps, state: CalendarState, planned: Planned): Promise<Done> => {
  const { event, file } = planned;
  const before = state.events[event.id];
  // An event written again for its links alone has not changed and keeps its note where it was, so the
  // files it holds for its attachments are still its own: not listed and converted again. Their links
  // are named by their files, which can differ from an attachment's name (`Q3: plan.docx` is linked as
  // `Q3_ plan.docx`) until the event's next whole write.
  const attached = before !== undefined && before.file === file && !changedSince(state, event) ? reusedAttachments(before, file) : await attachmentsOf(deps, event, file, before);
  const links = seriesLinksOf(state, event.id, event.seriesMasterId);
  const document = renderEventDocument({ event, zone: deps.timezone, attachments: attached.links, syncedAt: deps.clock.nowIso(), ...seriesNotes(state, file, links) });
  const written = await deps.files.writeText(file, document);
  if (!written.ok) {
    deps.logger.warn('event.failed', { event: event.id, cause: written.error.kind });
    const attempt = nextAttempt(state.retry?.[event.id], event.lastModified, eventName(event), written.error.message, dayOfRun(deps.clock.nowIso()));
    // Out of tries now: named under its own heading, not as a failure the next run will try again.
    const own = isGivenUp(attempt, event.lastModified) ? [] : [{ path: eventName(event), reason: written.error.message }];
    return {
      apply: (carried) => ({ ...carried, retry: recordAttempt(carried.retry, event.id, attempt) }),
      counted: { failed: 1 + attached.failed.length },
      notes: { failed: [...attached.failed, ...own] },
    };
  }
  const outputs = [file, ...attached.outputs];
  const archived = await archiveSuperseded(deps, before, outputs);
  const record: EventRecord = {
    file,
    lastModified: event.lastModified,
    subject: event.subject,
    outputs,
    ...(attached.failed.length > 0 ? { owed: true, ...markAfter(outputs, deps.repairs) } : {}),
    ...seriesNoteFor(event, links),
    marks: eventMarks(event),
  };
  const owing = owingFor(deps, state, event, attached.failed);
  const row = writtenChange({
    item: itemOf(deps, event.id),
    before: before === undefined ? undefined : { file: before.file, version: before.lastModified, marks: before.marks },
    after: { file, version: event.lastModified, marks: record.marks },
    when: event.lastModified,
    archived,
  });
  return {
    apply: (carried) => ({ ...withAge(withEvent(carried, event.id, record), event.id, eventAge(event)), retry: owing.retry(carried.retry) }),
    counted: { converted: 1, failed: attached.failed.length, skipped: attached.skipped.length },
    notes: { failed: owing.failed, skipped: attached.skipped },
    rows: row === undefined ? [] : [row],
    busy: attached.busy,
  };
};

// `busy` says that Microsoft was busy or did not answer, `gone` that it has no such event, and `left` that
// the event was not asked for in this run.
type Fetched = {
  readonly id: string;
  readonly event?: CalendarEvent;
  readonly failed?: string;
  readonly busy?: boolean;
  readonly gone?: boolean;
  readonly left?: true;
};

const fetchOne = async (deps: SyncCalendarDeps, id: string): Promise<Fetched> => {
  const answer = await deps.reader.event(id);
  if (answer.ok) return { id, event: answer.value };
  deps.logger.warn('event.unread', { event: id, cause: answer.error.kind });
  return { id, failed: answer.error.message, busy: isBusyKind(answer.error.kind), gone: notFound(answer.error) };
};

// An event out of tries has its one try a day, which the run can leave for the next one. One that arrives
// says nothing yet: its attachments are still to come.
const fetchLast = async (deps: SyncCalendarDeps, id: string): Promise<Fetched> => {
  const fetched = await tried(
    deps.lastTries,
    true,
    async () => fetchOne(deps, id),
    (entry) => (entry.failed === undefined ? undefined : entry.busy)
  );
  return fetched ?? { id, left: true };
};

// Whether a fetched event is written this run: not when it starts before `since`, not when the
// ledger already holds it at the same `lastModifiedDateTime`, which is what a delta re-read after
// a stopped run answers for everything that already landed, unless its record says an attachment
// failed at that version. The debt lives on the record: an entry in the retry ledger can be one that
// a run that could not fetch the event put there, which says nothing of an attachment. An event whose
// note links to what the state no longer holds is written again (`relink`), and so is one of a series
// written before notes linked their series, when a read fetches it.
// An event the state does not hold that a prune deleted, or would delete now, is not written again by
// a whole read: it comes back only with an end after the day of the last prune.
const prunedEvent = (state: CalendarState, event: CalendarEvent): boolean => {
  const moment = eventAgeMoment(event);
  return state.events[event.id] === undefined && prunedAway(state.prunedBefore, moment.age, moment.live);
};

const wanted = (deps: SyncCalendarDeps, input: SyncCalendarInput, state: CalendarState, event: CalendarEvent, relink: ReadonlySet<string>): boolean =>
  inReach(deps, input, event) &&
  !prunedEvent(state, event) &&
  (changedSince(state, event) || relink.has(event.id) || unlinked(state, event)) &&
  !isLeftAlone(state.retry?.[event.id], event.lastModified, dayOfRun(deps.clock.nowIso()));

const changedSince = (state: CalendarState, event: CalendarEvent): boolean => state.events[event.id]?.lastModified !== event.lastModified || state.events[event.id]?.owed === true;

const unlinked = (state: CalendarState, event: CalendarEvent): boolean => {
  const record = state.events[event.id];
  return record !== undefined && record.series === undefined && (event.kind === 'seriesMaster' || event.seriesMasterId !== undefined);
};

// A recurring series is kept whatever day it began: Outlook holds it as one event starting on its
// first occurrence, and a meeting that began before the day may be running still.
const inReach = (deps: SyncCalendarDeps, input: SyncCalendarInput, event: CalendarEvent): boolean =>
  input.since === undefined || event.kind === 'seriesMaster' || eventDay(event, deps.timezone) >= input.since;

// Every path an event other than this one holds, rewritten in this window or not. A rewritten event
// still holds its old file until its own write lands and puts it aside; handed to a namesake, that
// file would be put aside after the namesake's write, taking the namesake's fresh document with it.
const heldByOthers = (state: CalendarState, id: string): ReadonlyArray<string> =>
  Object.entries(state.events)
    .filter(([held]) => held !== id)
    .map(([, record]) => record.file);

// Paths settled one event at a time, in order, before the window's writes run side by side: two
// events sharing a subject and a day must not both be handed the same file.
const planWindow = (
  deps: SyncCalendarDeps,
  input: SyncCalendarInput,
  state: CalendarState,
  fetched: ReadonlyArray<Fetched>,
  relink: ReadonlySet<string>
): ReadonlyArray<Planned> => {
  const handedOut = new Set<string>();
  const planned: Planned[] = [];
  for (const entry of fetched) {
    if (entry.event === undefined || !wanted(deps, input, state, entry.event, relink)) continue;
    const taken = new Set([...heldByOthers(state, entry.event.id), ...handedOut]);
    const file = eventFileFor(calendarRoot(deps.kbRoot), entry.event, deps.timezone, taken, state.events[entry.event.id]?.file, deps.pathBudget);
    handedOut.add(file);
    planned.push({ event: entry.event, file });
  }
  return planned;
};

// An event that could not be read is named by the subject the state keeps for it, or by its id.
const nameHeld = (state: CalendarState, id: string): string => {
  const subject = state.events[id]?.subject ?? '';
  return subject.length > 0 ? subject : id;
};

// The cursor holds while an event fails, so the delta names it again on every run, and it is fetched
// again, nothing else saying whether it changed. It is named as a failure for three runs, then
// given up on, and then it no longer holds the cursor: it is fetched by its id once a day (`dueAttempts`).
const unread = (deps: SyncCalendarDeps, state: CalendarState, fetched: ReadonlyArray<Fetched>): Done => {
  const failures = fetched.flatMap((entry) => (entry.failed === undefined ? [] : [{ id: entry.id, name: nameHeld(state, entry.id), reason: entry.failed }]));
  const tried = triedReads(
    state.retry,
    fetched.filter((entry) => entry.failed === undefined).map((entry) => entry.id),
    failures,
    dayOfRun(deps.clock.nowIso())
  );
  // The ledger as it was when nothing moved in it, so a window with nothing to write saves nothing.
  const apply = tried.retry === state.retry ? (carried: CalendarState): CalendarState => carried : (carried: CalendarState): CalendarState => ({ ...carried, retry: tried.retry });
  return { apply, counted: { failed: tried.tried }, notes: { failed: tried.failed } };
};

const counted = (summary: RunSummary, results: ReadonlyArray<Done>): RunSummary =>
  results.reduce(
    (carried, done) => ({
      ...carried,
      converted: carried.converted + (done.counted.converted ?? 0),
      archived: carried.archived + (done.counted.archived ?? 0),
      skipped: carried.skipped + (done.counted.skipped ?? 0),
      failed: carried.failed + (done.counted.failed ?? 0),
    }),
    summary
  );

const noted = (notes: RunNotes, results: ReadonlyArray<Done>): RunNotes => ({
  ...notes,
  skipped: [...notes.skipped, ...results.flatMap((done) => done.notes.skipped ?? [])],
  failed: [...notes.failed, ...results.flatMap((done) => done.notes.failed ?? [])],
  archived: [...notes.archived, ...results.flatMap((done) => done.notes.archived ?? [])],
});

// `rows` wait for the next state save, which hands them over first: a row is on disk before the state
// that stops the next run from giving it again.
// `given` holds the key of each row of the run, recorded or not.
type Progressing = {
  readonly summary: RunSummary;
  readonly notes: RunNotes;
  readonly state: CalendarState;
  // The ledger as the run found it: an item out of tries since then is one this run gave up on.
  readonly before: CalendarState['retry'];
  readonly rows: ReadonlyArray<Change>;
  readonly given: ReadonlyArray<string>;
};

const fold = (carried: Progressing, results: ReadonlyArray<Done>): Progressing => ({
  summary: counted(carried.summary, results),
  notes: noted(carried.notes, results),
  state: results.reduce((state, done) => done.apply(state), carried.state),
  before: carried.before,
  rows: [...carried.rows, ...results.flatMap((done) => done.rows ?? [])],
  given: [...carried.given, ...results.flatMap((done) => (done.rows ?? []).map((row) => row.key))],
});

const save = async (deps: SyncCalendarDeps, input: SyncCalendarInput, progressing: Progressing): Promise<Result<Progressing, StepError>> => {
  const notes = withGaveUp(progressing.notes, gaveUpNotes(progressing.before, progressing.state.retry));
  const recorded = await recordAll(input, progressing.rows, { kind: KIND, source: CALENDAR_NAME, notes });
  if (!recorded.ok) return recorded;
  const written = await deps.files.writeText(`${calendarRoot(deps.kbRoot)}/${CALENDAR_STATE_FILE}`, serializeCalendarState({ ...progressing.state, lastRun: deps.clock.nowIso() }));
  return written.ok ? ok({ ...progressing, rows: [] }) : failed('saveState', written.error.kind, written.error.message);
};

// An event named for the reader: by its subject, or as what it is when it has none or never arrived.
const shownAs = (entry: Fetched): string => {
  if (entry.event === undefined) return 'an event that could not be read';
  return entry.event.subject.length > 0 ? entry.event.subject : '(no subject)';
};

// The events a run asks for by itself, since the delta does not name them: `due` are all of them, `last`
// those out of tries. `relink` are the events to write although they did not change.
// `unnamed` are those in the copy that a whole read of the calendar did not name.
type Asked = { readonly due: ReadonlySet<string>; readonly last: ReadonlySet<string>; readonly relink: ReadonlySet<string>; readonly unnamed: ReadonlySet<string> };

// An event the run asks for by itself that is before the kept day, or that a prune deleted, is never
// written, so it has nothing left to try. Kept, it would be asked for on every run.
const outOfPlace = (deps: SyncCalendarDeps, input: SyncCalendarInput, state: CalendarState, fetched: ReadonlyArray<Fetched>, asked: Asked): ReadonlyArray<string> =>
  fetched.filter(({ id, event }) => event !== undefined && asked.due.has(id) && (!inReach(deps, input, event) || prunedEvent(state, event))).map(({ id }) => id);

// One that could not be read in three runs and that the calendar, asked again on a later day, does not
// hold was deleted at a time the delta did not tell of. It goes as one the delta says is deleted. A
// mailbox that is not there answers the same for each of its events, so the calendar itself has to answer
// in this run first. One that a whole read did not name has that answer already.
const notHeld = async (deps: SyncCalendarDeps, state: CalendarState, fetched: ReadonlyArray<Fetched>, asked: Asked): Promise<ReadonlyArray<string>> => {
  const missing = fetched.filter(({ gone }) => gone === true).map(({ id }) => id);
  const last = missing.filter((id) => asked.last.has(id) && isGivenUp(state.retry?.[id], UNREAD));
  const { start, end } = agendaRange(deps.clock.nowIso());
  const answered = last.length > 0 && (await deps.reader.occurrences(start, end)).ok;
  return missing.filter((id) => asked.unnamed.has(id) || (answered && last.includes(id)));
};

const forgetting = (ids: ReadonlyArray<string>): Done => ({ apply: (carried) => ({ ...carried, retry: forgetAttempts(carried.retry, ids) }), counted: {}, notes: {} });

const writeWindow = async (deps: SyncCalendarDeps, input: SyncCalendarInput, carried: Progressing, ids: ReadonlyArray<string>, asked: Asked): Promise<ReadonlyArray<Done>> => {
  const { state } = carried;
  const fetched = await Promise.all(ids.map((id) => (asked.last.has(id) ? fetchLast(deps, id) : fetchOne(deps, id))));
  const planned = planWindow(deps, input, state, fetched, asked.relink);
  const written = await Promise.all(
    planned.map((entry) =>
      tried(
        deps.lastTries,
        asked.last.has(entry.event.id),
        async () => writeOne(deps, state, entry),
        (done) => done.busy === true
      )
    )
  );
  for (const entry of fetched) deps.progress.step(shownAs(entry));
  const gone = await notHeld(deps, state, fetched, asked);
  const beyond = outOfPlace(deps, input, state, fetched, asked);
  // An event left for the next run keeps its entry as it is. One that was read is always written: it is alone
  // in its window, so no other answer comes between.
  const settled = fetched.filter((entry) => entry.left !== true && !gone.includes(entry.id));
  const archived = await Promise.all(gone.map((id) => archiveGone(deps, state, id)));
  return [unread(deps, state, settled), ...archived, ...(beyond.length === 0 ? [] : [forgetting(beyond)]), ...written.filter((done) => done !== undefined)];
};

// An event out of tries is alone in its window: read and written before the next one is asked for. Beside
// three that never answer, one that was read would be left before its write, on every day.
const windowsOf = (ids: ReadonlyArray<string>, last: ReadonlySet<string>, concurrency: number): ReadonlyArray<ReadonlyArray<string>> => {
  const first = ids.filter((id) => !last.has(id));
  const together = Array.from({ length: Math.ceil(first.length / concurrency) }, (_, at) => first.slice(at * concurrency, (at + 1) * concurrency));
  return [...together, ...ids.filter((id) => last.has(id)).map((id) => [id])];
};

// Saved once per window that changed the ledger, so a stopped run resumes without rewriting what
// landed; a window that fetched and found nothing to write leaves the file alone.
const writeChanged = async (
  deps: SyncCalendarDeps,
  input: SyncCalendarInput,
  carried: Progressing,
  ids: ReadonlyArray<string>,
  asked: Asked
): Promise<Result<Progressing, StepError>> => {
  let progressing = carried;
  for (const window of windowsOf(ids, asked.last, input.concurrency)) {
    const next = fold(progressing, await writeWindow(deps, input, progressing, window, asked));
    const saved = next.state === progressing.state ? ok(next) : await save(deps, input, next);
    if (!saved.ok) return saved;
    progressing = saved.value;
  }
  return ok(progressing);
};

const ASKED_NONE: Asked = { due: new Set(), last: new Set(), relink: new Set(), unnamed: new Set() };

// A ledger entry holds a stale note back when the run recorded it, a new entry, since a second try in
// this run would spend one of the event's three, and when it is out of tries at any version, read or
// write: no run tries such an event again until its source changes and the delta names it.
const heldBack = (before: CalendarState, state: CalendarState, id: string): boolean => {
  const attempt = state.retry?.[id];
  return attempt !== undefined && (attempt !== before.retry?.[id] || isGivenUp(attempt, attempt.version));
};

// An exception filed before the kept day is out of reach, as `inReach` says: a series is kept whatever
// its day, and an exception is filed under the day it starts. This reads the day of the note, so an
// exception moved to before the kept day is read again for its links until its series stops moving.
const outOfReach = (input: SyncCalendarInput, record: EventRecord): boolean =>
  input.since !== undefined && record.series?.master !== undefined && dayOfNote(record.file) < input.since;

// A stale note is read again unless its ledger entry holds it back, or the run would not write it, an
// exception before the kept day, which would be read on every run for nothing.
const relinkable = (input: SyncCalendarInput, before: CalendarState, state: CalendarState, id: string, record: EventRecord): boolean =>
  !heldBack(before, state, id) && !outOfReach(input, record);

// The notes the state moved on from, in this run or one before: a series that gained or lost an
// exception, an exception whose series was written or refiled after it. Each is read again and written
// with its links in the same run. A relink that moves a note leaves the notes that link to it stale
// until the next run, and a note left out here keeps its stale link. A note written before the ids is
// read again the same way, one time.
const relinked = async (deps: SyncCalendarDeps, input: SyncCalendarInput, before: CalendarState, carried: Progressing): Promise<Result<Progressing, StepError>> => {
  const stale = new Set(staleSeriesLinks(carried.state));
  const relink = Object.entries(carried.state.events)
    .filter(([id, record]) => (stale.has(id) || record.marks === undefined) && relinkable(input, before, carried.state, id, record))
    .map(([id]) => id);
  if (relink.length === 0) return ok(carried);
  deps.progress.start(relink.length, CALENDAR_NAME);
  return writeChanged(deps, input, carried, relink, { ...ASKED_NONE, relink: new Set(relink) });
};

// The cursor waits for an event that could not be fetched or written, three runs. Then it goes on: the event
// is asked for by its id, and does not have the whole calendar read again on every run. The day it was taken
// reaching back to moves with it, and stays behind with it. A calendar with no cursor yet keeps the day of its
// last read, which says what a prune mark was made under.
const cursorAfter = (before: CalendarState, done: Progressing, deltaLink: string | undefined, since: string | undefined): CalendarState => {
  if (deltaLink !== undefined && !holdsCursor(before.retry, done.state.retry)) return withCursor({ ...done.state, since }, deltaLink);
  return before.deltaLink === undefined ? { ...done.state, since } : done.state;
};

// The agenda is not the state: an agenda that cannot be read or written is a failure in the report,
// and the events of the run stay saved. The rows of the agenda go to the change file before the new
// agenda goes on disk, so a run killed between the two gives them again.
const agendaFailed = (deps: SyncCalendarDeps, event: string, error: { readonly kind: string; readonly message: string }): ReadonlyArray<ReportEntry> => {
  deps.logger.warn(event, { cause: error.kind });
  return [{ path: AGENDA_FILE, reason: error.message }];
};

const writeAgenda = async (deps: SyncCalendarDeps, input: SyncCalendarInput, done: Progressing): Promise<Result<ReadonlyArray<ReportEntry>, StepError>> => {
  const range = agendaRange(deps.clock.nowIso());
  const read = await deps.reader.occurrences(range.start, range.end);
  if (!read.ok) return ok(agendaFailed(deps, 'agenda.unread', read.error));
  const path = `${calendarRoot(deps.kbRoot)}/${AGENDA_FILE}`;
  const current = agendaEntries(read.value, done.state, deps.kbRoot);
  const earlier = await deps.files.readText(path);
  // Written over, the changes since the last run would be told by no run.
  if (!earlier.ok && earlier.error.kind !== 'not-found') return ok(agendaFailed(deps, 'agenda.unread', earlier.error));
  const rows = earlier.ok ? agendaChanges({ previous: parseAgenda(earlier.value), current, range, given: new Set(done.given) }) : [];
  const recorded = await recordRows(input.recordChanges, rows);
  if (!recorded.ok) return recorded;
  const written = await deps.files.writeText(path, agendaText(current));
  return ok(written.ok ? [] : agendaFailed(deps, 'agenda.failed', written.error));
};

const finish = async (
  deps: SyncCalendarDeps,
  input: SyncCalendarInput,
  before: CalendarState,
  done: Progressing,
  deltaLink: string | undefined
): Promise<Result<SourceRun, StepError>> => {
  const saved = await save(deps, input, { ...done, state: cursorAfter(before, done, deltaLink, input.since) });
  if (!saved.ok) return saved;
  const agenda = await writeAgenda(deps, input, done);
  if (!agenda.ok) return agenda;
  const summary = { ...done.summary, failed: done.summary.failed + agenda.value.length };
  const notes = withGaveUp(
    { ...done.notes, failed: [...done.notes.failed, ...agenda.value], givenUp: givenUpNotes(done.state.retry) },
    gaveUpNotes(before.retry, done.state.retry)
  );
  await writeReport(deps, input, calendarRoot(deps.kbRoot), CALENDAR_NAME, summary, notes);
  return ok({ id: CALENDAR_ID, kind: KIND, source: CALENDAR_NAME, summary, notes });
};

type CalendarRead = EventsDelta & { readonly named?: ReadonlySet<string> };

// `named` are the events a whole read named, when it went on to the cursor that closes it. A read that was cut
// short says nothing of the events it does not name.
const wholeRead = (delta: EventsDelta): CalendarRead => (delta.deltaLink === undefined ? delta : { ...delta, named: new Set(delta.changes.map(({ id }) => id)) });

const readWhole = async (deps: SyncCalendarDeps): Promise<Result<CalendarRead, CalendarReaderError>> => {
  const whole = await deps.reader.eventsDelta(undefined);
  return whole.ok ? ok(wholeRead(whole.value)) : whole;
};

// A day earlier than the one the cursor was taken under: what the cursor passed over never comes back
// through it. It is read out first all the same, so what was removed since the last run is still put
// aside, then the delta is read whole for what the narrower reach passed over; an event already filed
// is fetched and left be.
// Graph answers 410 to a cursor whose sync state it no longer keeps: the calendar is read from the
// start, which reaches as far back as a wider day would.
const deltaFor = async (deps: SyncCalendarDeps, state: CalendarState, since: string | undefined): Promise<Result<CalendarRead, CalendarReaderError>> => {
  if (state.deltaLink === undefined) return readWhole(deps);
  const drained = await deps.reader.eventsDelta(state.deltaLink);
  if (!drained.ok && expiredCursor(drained.error)) {
    deps.logger.warn('calendar.cursor-expired', {});
    return readWhole(deps);
  }
  if (!drained.ok || !widens(state.since, since)) return drained;
  const whole = await readWhole(deps);
  return whole.ok ? ok({ ...whole.value, changes: [...drained.value.changes, ...whole.value.changes] }) : whole;
};

// One line for all events whose list of files the source did not give: the next run asks again.
const notListed = (failed: ReadonlyArray<ReportEntry>): Done => ({ ...NOTHING, counted: { failed: failed.length }, notes: { failed } });

// The events in the copy that a whole read of the calendar should have named and did not. One that was deleted
// before the calendar had a cursor is one: no later read names it. That alone does not say that it is gone, so
// each is asked for by its id, and only one that Microsoft does not have moves. One before the kept day is
// left as it is, and so is one that is out of tries for this day.
const unnamedEvents = (deps: SyncCalendarDeps, state: CalendarState, input: SyncCalendarInput, named: ReadonlySet<string> | undefined): ReadonlyArray<string> => {
  if (named === undefined) return [];
  const today = dayOfRun(deps.clock.nowIso());
  return Object.entries(state.events)
    .filter(([id, record]) => !named.has(id) && filedInReach(input, record) && !isLeftAlone(state.retry?.[id], state.retry?.[id]?.version ?? '', today))
    .map(([id]) => id);
};

// The reach of a run for an event as it was filed: a series is kept whatever its day.
const filedInReach = (input: SyncCalendarInput, record: EventRecord): boolean =>
  input.since === undefined || record.series?.exceptions !== undefined || dayOfNote(record.file) >= input.since;

// Once each: a delta can name an event twice when it changed twice while the pages were read, and
// a second fetch of the same event would only find it unchanged.
const changedIds = (changes: ReadonlyArray<EventChange>): ReadonlyArray<string> => [...new Set(changes.filter((change) => !change.removed).map((change) => change.id))];

// The events to ask for although the delta may not name them, those out of tries at the end.
const dueEvents = (deps: SyncCalendarDeps, state: CalendarState): ReadonlyArray<string> =>
  lastTriesLast(dueAttempts(state.retry, dayOfRun(deps.clock.nowIso())), (id) => lastAsked(state.retry?.[id], state.retry?.[id]?.version ?? ''));

// One that was read and not written is written also when the calendar says nothing new of it: its entry
// stands for that write, and would have it fetched on every run.
const askedFor = (state: CalendarState, due: ReadonlyArray<string>, unnamed: ReadonlyArray<string>): Asked => ({
  unnamed: new Set(unnamed),
  due: new Set(due),
  last: new Set(due.filter((id) => isGivenUp(state.retry?.[id], state.retry?.[id]?.version ?? ''))),
  relink: new Set(due.filter((id) => state.retry?.[id]?.version !== UNREAD)),
});

// Names the notes that a repair writes again: all of an event that waits for it, and the cards that lack a part of one that
// was written since and is still owed.
const nameOwed = async (deps: SyncCalendarDeps, state: CalendarState, ids: ReadonlyArray<string>): Promise<void> => {
  const owed = ids.flatMap((id) => (state.events[id]?.owed === true ? [state.events[id]] : []));
  const whole = owed.flatMap((record) => (record.again === undefined ? [] : [record.file, ...record.outputs]));
  const tried = owed.filter((record) => record.again === undefined).flatMap(filesOfEvent);
  deps.repairs?.name([...whole, ...(await notesToRepair(deps.files, tried))], [], safeTextsIn(owed));
};

// The line that says how many files that lacked a part are whole now.
const repairedOf = async (repaired: () => Promise<number>): Promise<Pick<SourceRun, 'remark'>> => {
  const remark = mendedRemark(await repaired(), CALENDAR_NAME);
  return remark === undefined ? {} : { remark };
};

// The events to write again are saved as owed before the first of their files is on the disk. A run that is
// killed later leaves notes that look whole beside a record that lacks their files, and the next one looks at
// the notes. The cursor, the day of the last run and the
// mark of a prune stay as they were: this run did not read further back yet.
const saveOwed = async (deps: SyncCalendarDeps, before: CalendarState, state: CalendarState): Promise<Result<void, StepError>> => {
  if (state.events === before.events) return ok(undefined);
  const written = await saveStateWith({ files: deps.files, saveState: deps.saveNow }, `${calendarRoot(deps.kbRoot)}/${CALENDAR_STATE_FILE}`, () => serializeCalendarState(state));
  return written.ok ? ok(undefined) : failed('saveState', written.error.kind, written.error.message);
};

export const createSyncCalendar =
  (run: SyncCalendarDeps): SyncCalendar =>
  async (input) => {
    const held = await loadState(run);
    if (!held.ok) return held;
    const loaded: CalendarState = { ...held.value, version: CALENDAR_STATE_VERSION };
    const deps: SyncCalendarDeps = { ...run, lastRun: loaded.lastRun };
    // A day given by hand that reaches further back than the cursor gets the old events again.
    const kept = reachingBack(loaded, { [CALENDAR_ID]: loaded.since }, input.since);
    const delta = await deltaFor(deps, kept, input.since);
    if (!delta.ok) return refusedStep('eventsDelta', delta.error);
    const removed = new Set(delta.value.changes.flatMap((change) => (change.removed ? [change.id] : [])));
    const changed = new Set(changedIds(delta.value.changes));
    const { state, notRead, cut } = input.dryRun ? { state: kept, notRead: [], cut: new Map() } : await withWholeLists(deps, kept, removed, input.concurrency);
    const due = dueEvents(deps, state).filter((id) => !removed.has(id) && !changed.has(id));
    const ids = [...changed, ...due];
    if (input.dryRun) return ok({ id: CALENDAR_ID, kind: KIND, source: CALENDAR_NAME, summary: { ...EMPTY, queued: ids.length }, notes: NO_NOTES });
    const owed = await saveOwed(deps, kept, { ...state, prunedBefore: loaded.prunedBefore, reachedBack: loaded.reachedBack });
    if (!owed.ok) return owed;
    const repaired = async (): Promise<number> => countRepairedCards(deps.files, cut, { before: [], now: [] });
    input.beforeStop?.({ mended: repaired });
    deps.logger.info('calendar.delta', { changed: ids.length, removed: removed.size });
    const gone = await Promise.all(delta.value.changes.filter((change) => change.removed).map((change) => archiveGone(deps, state, change.id)));
    const unnamed = unnamedEvents(deps, state, input, delta.value.named).filter((id) => !removed.has(id));
    const all = [...new Set([...unnamed, ...ids])];
    await nameOwed(deps, state, all);
    deps.progress.start(all.length, CALENDAR_NAME);
    const written = await writeChanged(
      deps,
      input,
      fold({ summary: EMPTY, notes: NO_NOTES, state, before: state.retry, rows: [], given: [] }, [...gone, notListed(notRead)]),
      all,
      askedFor(state, due, unnamed)
    );
    const linked = written.ok ? await relinked(deps, input, state, written.value) : written;
    deps.progress.done();
    if (!linked.ok) return linked;
    const done = await finish(deps, input, state, linked.value, delta.value.deltaLink);
    return done.ok ? ok({ ...done.value, ...(await repairedOf(repaired)) }) : done;
  };
