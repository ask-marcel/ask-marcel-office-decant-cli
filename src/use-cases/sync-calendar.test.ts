import { describe, expect, it } from 'bun:test';
import { basename } from 'node:path';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import { emptyCalendarState, eventMarks, serializeCalendarState, withCursor, withEvent } from '../domain/calendar-state.ts';
import type { CalendarState, EventRecord } from '../domain/calendar-state.ts';
import { freeSegment } from '../domain/kb-path.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import type { CalendarReaderFake, CalendarReaderSeed } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { ProgressFake } from '../test-helpers/progress-fake.ts';
import type { EventAttachment } from './ports/calendar-reader.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import type { RunNotes, RunSummary } from './sync-site.ts';

const ROOT = 'kb/Calendar';
const STATE_PATH = `${ROOT}/.sync-state.json`;

const event = (id: string, subject: string, start: string, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  subject,
  kind: 'singleInstance',
  start,
  end: start,
  allDay: false,
  cancelled: false,
  organizer: { name: 'Valerie', address: 'me@example.com' },
  attendees: [{ name: 'Jane Doe', address: 'jane@example.com', response: 'accepted', required: true }],
  location: '',
  joinUrl: '',
  webLink: `https://outlook.office365.com/owa/?itemid=${id}`,
  recurrence: '',
  response: 'organizer',
  categories: [],
  hasAttachments: false,
  lastModified: start,
  body: '<p>Agenda</p>',
  ...over,
});

const OFFSITE = event('a', 'Offsite planning', '2026-09-12T07:00:00Z', { hasAttachments: true });
const STANDUP = event('b', 'Standup', '2026-09-10T08:00:00Z');

const run = async (
  seeds: { reader?: CalendarReaderSeed; files?: FilesFakeSeed; dryRun?: boolean; concurrency?: number; since?: string; pathBudget?: number } = {}
): Promise<{
  summary: RunSummary;
  source: string;
  notes: RunNotes;
  files: FilesFake;
  logger: LoggerFake;
  reader: CalendarReaderFake;
  progress: ProgressFake;
  ok: boolean;
  error?: StepError;
}> => {
  const files = createFilesFake(seeds.files);
  const logger = createLoggerFake();
  const progress = createProgressFake();
  const reader = createCalendarReaderFake({
    changes: [
      { id: 'a', removed: false },
      { id: 'b', removed: false },
    ],
    deltaLink: 'https://graph/delta?token=next',
    events: { a: OFFSITE, b: STANDUP },
    attachments: { a: [{ id: 'att-1', name: 'Venues.xlsx', contentType: 'application/vnd.ms-excel', size: 2048 }] },
    markdown: { 'att-1': '---\nname: Venues.xlsx\n---\n\n| Venue | Cost |\n' },
    ...seeds.reader,
  });
  const syncCalendar = createSyncCalendar({
    reader,
    files,
    clock: createClockFake('2026-09-12T14:00:00Z'),
    logger,
    progress,
    kbRoot: 'kb',
    timezone: 'UTC',
    pathBudget: seeds.pathBudget,
  });
  const outcome = await syncCalendar({ dryRun: seeds.dryRun ?? false, concurrency: seeds.concurrency ?? 4, since: seeds.since });
  const empty = {
    summary: { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
    source: 'Calendar',
    notes: { skipped: [], failed: [], givenUp: [], archived: [] },
  };
  return outcome.ok ? { ...outcome.value, files, logger, reader, progress, ok: true } : { ...empty, files, logger, reader, progress, ok: false, error: outcome.error };
};

type StoredState = { lastRun: string; deltaLink?: string; events: Record<string, { file: string; lastModified: string; subject: string; outputs: string[] }> };

const stateOf = (files: FilesFake): StoredState => JSON.parse(files.written.get(STATE_PATH) ?? '{}');

describe('syncing the calendar', () => {
  it('the run names its kind of source, calendar, for the file of the problems of the run', async () => {
    const ran = await run();

    expect(ran).toMatchObject({ kind: 'calendar' });
  });

  it('a first run reads the delta whole, fetches each event, writes it under the day it starts with what it carried beside it, and keeps the cursor', async () => {
    const done = await run();

    expect(done.summary.converted).toBe(2);
    expect(done.reader.calls).toContain('eventsDelta:fresh');
    expect(done.files.writeLog.filter((path) => path.endsWith('.md'))).toEqual([
      `${ROOT}/2026-09-10/Standup.md`,
      `${ROOT}/2026-09-12/Offsite planning.attachments/Venues.xlsx.md`,
      `${ROOT}/2026-09-12/Offsite planning.md`,
    ]);
    expect(done.files.written.get(`${ROOT}/2026-09-12/Offsite planning.md`)).toContain('- [Venues.xlsx](<Offsite planning.attachments/Venues.xlsx.md>)');
    expect(done.files.written.get(`${ROOT}/2026-09-12/Offsite planning.attachments/Venues.xlsx.md`)).toContain('event: Offsite planning\nname: Venues.xlsx');
    expect(stateOf(done.files)).toMatchObject({
      deltaLink: 'https://graph/delta?token=next',
      events: {
        a: {
          file: `${ROOT}/2026-09-12/Offsite planning.md`,
          subject: 'Offsite planning',
          outputs: [`${ROOT}/2026-09-12/Offsite planning.md`, `${ROOT}/2026-09-12/Offsite planning.attachments/Venues.xlsx.md`],
        },
      },
    });
  });

  it('a second run asks for what changed since the cursor, and fetches only what the delta named', async () => {
    const state = withEvent(withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), 'b', {
      file: `${ROOT}/2026-09-10/Standup.md`,
      lastModified: STANDUP.lastModified,
      subject: 'Standup',
      outputs: [`${ROOT}/2026-09-10/Standup.md`],
      marks: eventMarks(STANDUP),
    });
    const done = await run({ reader: { changes: [{ id: 'a', removed: false }] }, files: { texts: { [STATE_PATH]: serializeCalendarState(state) } } });

    expect(done.reader.calls).toContain('eventsDelta:https://graph/delta?token=1');
    expect(done.reader.calls.filter((call) => call.startsWith('event:'))).toEqual(['event:a']);
    expect(done.summary.converted).toBe(1);
  });

  it('an event the delta named that has not changed since it was written is fetched and left alone, which is what a re-read after a stopped run costs', async () => {
    const state = withEvent(emptyCalendarState(), 'b', {
      file: `${ROOT}/2026-09-10/Standup.md`,
      lastModified: STANDUP.lastModified,
      subject: 'Standup',
      outputs: [`${ROOT}/2026-09-10/Standup.md`],
      marks: eventMarks(STANDUP),
    });
    const done = await run({ reader: { changes: [{ id: 'b', removed: false }] }, files: { texts: { [STATE_PATH]: serializeCalendarState(state) } } });

    expect(done.summary.converted).toBe(0);
    expect(done.files.writeLog).toEqual([STATE_PATH, `${ROOT}/_agenda.jsonl`]);
  });

  it('an event moved to another day is written under the new day, and the copy under the old day and what it carried go to the archive', async () => {
    const state = withEvent(emptyCalendarState(), 'a', {
      file: `${ROOT}/2026-09-05/Offsite planning.md`,
      lastModified: '2026-09-01T00:00:00Z',
      subject: 'Offsite planning',
      outputs: [`${ROOT}/2026-09-05/Offsite planning.md`, `${ROOT}/2026-09-05/Offsite planning.attachments/Old.docx.md`],
    });
    const done = await run({
      reader: { changes: [{ id: 'a', removed: false }] },
      files: {
        texts: {
          [STATE_PATH]: serializeCalendarState(state),
          [`${ROOT}/2026-09-05/Offsite planning.md`]: 'the event',
          [`${ROOT}/2026-09-05/Offsite planning.attachments/Old.docx.md`]: 'the attachment',
        },
      },
    });

    expect(done.summary.converted).toBe(1);
    expect(done.files.moves.map((move) => move.to)).toEqual([
      'kb/_archive/2026-09-12/Calendar/2026-09-05/Offsite planning.md',
      'kb/_archive/2026-09-12/Calendar/2026-09-05/Offsite planning.attachments/Old.docx.md',
    ]);
  });

  it('an event deleted at the source is put aside with what it carried, and named in the report', async () => {
    const state = withEvent(emptyCalendarState(), 'gone', {
      file: `${ROOT}/2026-09-01/Cancelled call.md`,
      lastModified: 'x',
      subject: 'Cancelled call',
      outputs: [`${ROOT}/2026-09-01/Cancelled call.md`],
    });
    const done = await run({
      reader: { changes: [{ id: 'gone', removed: true }] },
      files: { texts: { [STATE_PATH]: serializeCalendarState(state), [`${ROOT}/2026-09-01/Cancelled call.md`]: 'the event' } },
    });

    expect(done.summary.archived).toBe(1);
    expect(done.notes.archived).toEqual([{ path: 'Cancelled call', reason: 'deleted from the calendar' }]);
    expect(done.files.moves).toEqual([{ from: `${ROOT}/2026-09-01/Cancelled call.md`, to: 'kb/_archive/2026-09-12/Calendar/2026-09-01/Cancelled call.md' }]);
    expect(stateOf(done.files).events).toEqual({});
    expect(done.files.written.get(`${ROOT}/_sync-report.md`)).toContain('Cancelled call');
  });

  // Given up on, then deleted: nobody can fix it now, and named as failed it would stay in every report.
  it('an event given up on and then deleted from the calendar is no longer named as given up, written or not', async () => {
    const tries = { attempts: 3, version: 'unread', name: 'never', reason: 'no such event: never' };
    const written = withEvent(emptyCalendarState(), 'gone', { file: `${ROOT}/2026-09-01/Cancelled call.md`, lastModified: 'x', subject: 'Cancelled call', outputs: [] });
    const state = { ...written, retry: { never: tries, gone: { ...tries, name: 'gone' }, kept: { ...tries, name: 'kept' } } };
    const done = await run({
      reader: {
        changes: [
          { id: 'never', removed: true },
          { id: 'gone', removed: true },
        ],
      },
      files: { texts: { [STATE_PATH]: serializeCalendarState(state) } },
    });

    expect(done.notes.givenUp).toEqual([{ path: 'kept', reason: 'no such event: never' }]);
    expect(Object.keys(JSON.parse(done.files.written.get(STATE_PATH) ?? '{}').retry)).toEqual(['kept']);
  });

  it('a removal the ledger never held is nothing, and a cancelled meeting stays, marked', async () => {
    const done = await run({
      reader: {
        changes: [
          { id: 'never', removed: true },
          { id: 'b', removed: false },
        ],
        events: { b: { ...STANDUP, cancelled: true } },
      },
    });

    expect(done.summary).toMatchObject({ converted: 1, archived: 0 });
    expect(done.files.written.get(`${ROOT}/2026-09-10/Standup.md`)).toContain('cancelled: true');
  });

  it('an event that cannot be fetched is reported as failed, and the cursor is kept where it was so the next run asks for it again', async () => {
    const done = await run({ reader: { failEvents: ['a'] } });

    expect(done.summary).toMatchObject({ converted: 1, failed: 1 });
    expect(done.notes.failed).toEqual([{ path: 'a', reason: 'no such event: a' }]);
    expect(done.logger.calls).toContainEqual({ level: 'warn', event: 'event.unread', meta: { event: 'a', cause: 'permanent' } });
    expect(stateOf(done.files).deltaLink).toBeUndefined();
  });

  // The cursor holds while an event fails, so the delta names it again on every run. After three runs
  // it is still fetched, since nothing else says whether it changed, but no longer counts as a
  // failure, and the cursor moves on.
  it('an event that cannot be fetched three runs running is named once as given up, and the run after moves the cursor on', async () => {
    const failing = async (carried?: Awaited<ReturnType<typeof run>>): ReturnType<typeof run> =>
      run({ reader: { failEvents: ['a'] }, files: { texts: carried === undefined ? {} : { [STATE_PATH]: carried.files.written.get(STATE_PATH) ?? '' } } });
    const third = await failing(await failing(await failing()));
    const fourth = await failing(third);
    const unreadable = [{ path: 'a', reason: 'no such event: a' }];

    expect(third.notes.gaveUp).toEqual(unreadable);
    expect(third.summary.failed).toBe(1);
    expect(stateOf(third.files).deltaLink).toBeUndefined();
    expect(fourth.summary.failed).toBe(0);
    expect(fourth.notes.givenUp).toEqual(unreadable);
    expect(stateOf(fourth.files).deltaLink).toBe('https://graph/delta?token=next');
  });

  it('an event whose file will not write three runs running is left alone by the fourth, which moves the cursor on', async () => {
    const failing = async (carried?: Awaited<ReturnType<typeof run>>): ReturnType<typeof run> =>
      run({ files: { texts: carried === undefined ? {} : { [STATE_PATH]: carried.files.written.get(STATE_PATH) ?? '' }, failWritesMatching: 'Offsite planning.md' } });
    const third = await failing(await failing(await failing()));
    const fourth = await failing(third);

    expect(third.notes.gaveUp).toEqual([{ path: 'Offsite planning', reason: `cannot write ${ROOT}/2026-09-12/Offsite planning.md` }]);
    expect(fourth.summary.failed).toBe(0);
    expect(fourth.logger.calls.some((call) => call.event === 'event.failed')).toBe(false);
    expect(stateOf(fourth.files).deltaLink).toBe('https://graph/delta?token=next');

    const fetched = await run({
      files: { texts: { [STATE_PATH]: fourth.files.written.get(STATE_PATH) ?? '' } },
      reader: { events: { a: { ...OFFSITE, lastModified: '2026-09-13T08:00:00Z' }, b: STANDUP } },
    });

    expect(fetched.summary.converted).toBe(1);
    expect(JSON.parse(fetched.files.written.get(STATE_PATH) ?? '{}').retry).toBeUndefined();
  });

  it('an attachment with a sheet too large for its note is linked, and the report names the sheet once', async () => {
    const text = '## Rows\n\n_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._';
    const done = await run({ reader: { markdown: { 'att-1': text } } });

    expect(done.summary).toMatchObject({ converted: 2, skipped: 1, failed: 0 });
    expect(done.notes.skipped).toEqual([
      {
        path: 'Offsite planning/Venues.xlsx, the sheet Rows (about 60,006 cells)',
        reason: 'its note was written without it, since it is too large: open the file itself to read it',
      },
    ]);
    expect(done.files.written.get(`${ROOT}/2026-09-12/Offsite planning.md`)).toContain('## Attachments');
  });

  it('an attachment the library will not render, a picture, is left out and said to be, and the event lands without it with its cursor kept', async () => {
    const done = await run({ reader: { failAttachments: ['att-1'] } });

    expect(done.summary).toMatchObject({ converted: 2, skipped: 1, failed: 0 });
    expect(done.notes.skipped).toEqual([{ path: 'Offsite planning/Venues.xlsx', reason: 'cannot convert att-1' }]);
    expect(done.files.written.get(`${ROOT}/2026-09-12/Offsite planning.md`)).not.toContain('## Attachments');
    expect(stateOf(done.files).events['a']?.outputs).toEqual([`${ROOT}/2026-09-12/Offsite planning.md`]);
    expect(stateOf(done.files).deltaLink).toBe('https://graph/delta?token=next');
  });

  it('an attachment that fails for any other reason is a failure to try again, and holds the cursor back', async () => {
    const done = await run({ files: { failWritesMatching: 'Venues.xlsx' } });

    expect(done.summary).toMatchObject({ converted: 2, skipped: 0, failed: 1 });
    expect(done.notes.failed).toEqual([{ path: 'Offsite planning/Venues.xlsx', reason: `cannot write ${ROOT}/2026-09-12/Offsite planning.attachments/Venues.xlsx.md` }]);
    expect(stateOf(done.files).deltaLink).toBeUndefined();
  });

  it('an event without attachments carries no attachment section and records only its own file', async () => {
    const done = await run();

    expect(done.files.written.get(`${ROOT}/2026-09-10/Standup.md`)).not.toContain('## Attachments');
    expect(stateOf(done.files).events['b']?.outputs).toEqual([`${ROOT}/2026-09-10/Standup.md`]);
  });

  it('an event whose attachments cannot be listed lands without them, and the listing is named as failed', async () => {
    const done = await run({ reader: { failListing: ['a'] } });

    expect(done.summary).toMatchObject({ converted: 2, failed: 1 });
    expect(done.notes.failed).toEqual([{ path: 'Offsite planning/attachments', reason: 'Graph is busy' }]);
    expect(done.files.written.has(`${ROOT}/2026-09-12/Offsite planning.md`)).toBe(true);
  });

  it('an event whose file and attachment both fail to write counts both, and is logged by id', async () => {
    const done = await run({ files: { failWritesMatching: 'Offsite planning' } });

    expect(done.summary).toMatchObject({ converted: 1, failed: 2 });
    expect(done.notes.failed.map((note) => note.path)).toEqual(['Offsite planning/Venues.xlsx', 'Offsite planning']);
  });

  it('an event rewritten under the same day keeps its file where it is, with nothing moved aside', async () => {
    const state = withEvent(emptyCalendarState(), 'b', {
      file: `${ROOT}/2026-09-10/Standup.md`,
      lastModified: 'older',
      subject: 'Standup',
      outputs: [`${ROOT}/2026-09-10/Standup.md`],
    });
    const done = await run({ reader: { changes: [{ id: 'b', removed: false }] }, files: { texts: { [STATE_PATH]: serializeCalendarState(state) } } });

    expect(done.summary.converted).toBe(1);
    expect(done.files.moves).toHaveLength(0);
  });

  it('a file that will not move aside is logged with its path and the run carries on, for a refile and for a deletion alike', async () => {
    const refiled = withEvent(emptyCalendarState(), 'a', {
      file: `${ROOT}/2026-09-05/Offsite planning.md`,
      lastModified: 'older',
      subject: 'Offsite planning',
      outputs: [`${ROOT}/2026-09-05/Offsite planning.md`],
    });
    const state = withEvent(refiled, 'gone', {
      file: `${ROOT}/2026-09-01/Cancelled call.md`,
      lastModified: 'x',
      subject: 'Cancelled call',
      outputs: [`${ROOT}/2026-09-01/Cancelled call.md`],
    });
    const done = await run({
      reader: {
        changes: [
          { id: 'a', removed: false },
          { id: 'gone', removed: true },
        ],
      },
      files: { texts: { [STATE_PATH]: serializeCalendarState(state) }, failMoveWith: { kind: 'write-failed', path: 'x', message: 'disk is read-only' } },
    });

    expect(done.ok).toBe(true);
    expect(done.logger.calls).toContainEqual({ level: 'warn', event: 'supersede.failed', meta: { path: `${ROOT}/2026-09-05/Offsite planning.md`, cause: 'write-failed' } });
    expect(done.logger.calls).toContainEqual({ level: 'warn', event: 'archive.failed', meta: { path: `${ROOT}/2026-09-01/Cancelled call.md`, cause: 'write-failed' } });
  });

  it('an event starting on the --since day itself is written, since the day is included', async () => {
    const done = await run({ since: '2026-09-10' });

    expect(done.summary.converted).toBe(2);
  });

  it('a new event sharing a subject and a day with one the ledger already holds takes a file of its own', async () => {
    const state = withEvent(emptyCalendarState(), 'older', {
      file: `${ROOT}/2026-09-10/Standup.md`,
      lastModified: 'x',
      subject: 'Standup',
      outputs: [`${ROOT}/2026-09-10/Standup.md`],
    });
    const done = await run({ reader: { changes: [{ id: 'b', removed: false }] }, files: { texts: { [STATE_PATH]: serializeCalendarState(state) } } });

    const file = stateOf(done.files).events['b']?.file ?? '';
    expect(file).not.toBe(`${ROOT}/2026-09-10/Standup.md`);
    expect(file).toContain(`${ROOT}/2026-09-10/Standup-`);
  });

  it('two new events sharing a subject and a day, written in one window, each take a file of their own', async () => {
    const done = await run({ reader: { events: { a: event('a', 'Standup', '2026-09-10T08:00:00Z'), b: event('b', 'Standup', '2026-09-10T09:00:00Z') } } });

    const events = stateOf(done.files).events;
    expect(events['a']?.file).toBe(`${ROOT}/2026-09-10/Standup.md`);
    expect(events['b']?.file).toStartWith(`${ROOT}/2026-09-10/Standup-`);
  });

  it('an event renamed in the same window as its namesake puts only its own old document aside, and the namesake is rewritten in the file its record names', async () => {
    const renamed = { file: `${ROOT}/2026-09-10/Call.md`, lastModified: 'older', subject: 'Call', outputs: [`${ROOT}/2026-09-10/Call.md`] };
    // Where the namesake was put while the renamed event held the plain name.
    const namesakeFile = `${ROOT}/2026-09-10/${freeSegment('Call.md', 'b', (name) => name === 'Call.md')}`;
    const namesake = { file: namesakeFile, lastModified: 'older', subject: 'Call', outputs: [namesakeFile] };
    const state = withEvent(withEvent(emptyCalendarState(), 'a', renamed), 'b', namesake);
    const done = await run({
      reader: { events: { a: event('a', 'Meeting', '2026-09-10T08:00:00Z'), b: event('b', 'Call', '2026-09-10T09:00:00Z', { body: '<p>Bring the contract</p>' }) } },
      files: { texts: { [STATE_PATH]: serializeCalendarState(state), [renamed.file]: 'the call as it was', [namesake.file]: 'the namesake as it was' } },
    });

    const recorded = stateOf(done.files).events['b']?.file ?? '';
    expect(done.files.written.get(recorded)).toContain('Bring the contract');
    expect(done.files.moves).toEqual([{ from: renamed.file, to: 'kb/_archive/2026-09-12/Calendar/2026-09-10/Call.md' }]);
    expect(done.files.written.get('kb/_archive/2026-09-12/Calendar/2026-09-10/Call.md')).toBe('the call as it was');
  });

  it('three events sharing a subject and a day land in three files, though Graph opens all their ids alike', async () => {
    const ids = ['AAMkADU3-one', 'AAMkADU3-two', 'AAMkADU3-three'];
    const done = await run({
      reader: { changes: ids.map((id) => ({ id, removed: false })), events: Object.fromEntries(ids.map((id) => [id, event(id, 'Standup', '2026-09-10T08:00:00Z')])) },
    });

    expect(new Set(Object.values(stateOf(done.files).events).map((record) => record.file)).size).toBe(3);
  });

  it('an event the delta named twice is fetched once', async () => {
    const done = await run({
      reader: {
        changes: [
          { id: 'a', removed: false },
          { id: 'a', removed: false },
        ],
      },
      dryRun: true,
    });

    expect(done.summary.queued).toBe(1);
  });

  it('an event with no subject whose file will not write is named as its note is', async () => {
    const done = await run({ reader: { events: { a: { ...OFFSITE, subject: '' }, b: STANDUP } }, files: { failWritesMatching: 'event a.md' } });

    expect(done.notes.failed.map((entry) => entry.path)).toEqual(['event a']);
  });

  it('an event whose file will not write is reported as failed with whatever it carried, and the cursor is kept', async () => {
    const done = await run({ files: { failWritesMatching: 'Offsite planning.md' } });

    expect(done.summary).toMatchObject({ converted: 1, failed: 1 });
    expect(done.notes.failed).toEqual([{ path: 'Offsite planning', reason: `cannot write ${ROOT}/2026-09-12/Offsite planning.md` }]);
    expect(done.logger.calls).toContainEqual({ level: 'warn', event: 'event.failed', meta: { event: 'a', cause: 'write-failed' } });
    expect(stateOf(done.files).events['a']).toBeUndefined();
    expect(stateOf(done.files).deltaLink).toBeUndefined();
  });

  it('events starting before --since are listed and not written, and the cursor moves past them', async () => {
    const done = await run({ since: '2026-09-11' });

    expect(done.summary.converted).toBe(1);
    expect(done.files.written.has(`${ROOT}/2026-09-10/Standup.md`)).toBe(false);
    expect(stateOf(done.files).deltaLink).toBe('https://graph/delta?token=next');
  });

  // A cursor reports only what changed after it, so a day moved earlier would otherwise never see
  // the events the narrower read passed over.
  it('a day moved earlier than the one the cursor was taken under reads the delta whole again, and writes only what it had left out', async () => {
    const filed = {
      file: `${ROOT}/2026-09-12/Offsite planning.md`,
      lastModified: OFFSITE.lastModified,
      subject: 'Offsite planning',
      outputs: [`${ROOT}/2026-09-12/Offsite planning.md`],
      marks: eventMarks(OFFSITE),
    };
    const state = withEvent({ ...withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), since: '2026-09-11' }, 'a', filed);

    const done = await run({ since: '2026-09-01', files: { texts: { [STATE_PATH]: serializeCalendarState(state) } } });

    expect(done.reader.calls).toContain('eventsDelta:fresh');
    expect(done.summary.converted).toBe(1);
    expect(done.files.written.has(`${ROOT}/2026-09-10/Standup.md`)).toBe(true);
    expect(stateOf(done.files)).toMatchObject({ since: '2026-09-01', deltaLink: 'https://graph/delta?token=next' });
  });

  it('moving the day earlier reads the old cursor out first, so an event removed since the last run is still put aside', async () => {
    const gone = {
      file: `${ROOT}/2026-09-11/Cancelled call.md`,
      lastModified: '2026-09-01T00:00:00Z',
      subject: 'Cancelled call',
      outputs: [`${ROOT}/2026-09-11/Cancelled call.md`],
    };
    const state = withEvent({ ...withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), since: '2026-09-11' }, 'gone', gone);

    const done = await run({
      since: '2026-09-01',
      reader: { changesFrom: { 'https://graph/delta?token=1': [{ id: 'gone', removed: true }] } },
      files: { texts: { [STATE_PATH]: serializeCalendarState(state), [`${ROOT}/2026-09-11/Cancelled call.md`]: 'the event' } },
    });

    expect(done.reader.calls.filter((call) => call.startsWith('eventsDelta'))).toEqual(['eventsDelta:https://graph/delta?token=1', 'eventsDelta:fresh']);
    expect(done.files.moves).toEqual([{ from: `${ROOT}/2026-09-11/Cancelled call.md`, to: 'kb/_archive/2026-09-12/Calendar/2026-09-11/Cancelled call.md' }]);
    expect(done.summary).toMatchObject({ converted: 2, archived: 1 });
    expect(done.logger.calls.filter((call) => call.level === 'warn')).toStrictEqual([]);
  });

  it('the same day, or a later one, keeps following the cursor; all widens it, and keeps no day', async () => {
    const texts = { [STATE_PATH]: serializeCalendarState({ ...withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), since: '2026-09-11' }) };

    for (const since of ['2026-09-11', '2026-09-12']) {
      const kept = await run({ since, files: { texts } });

      expect(kept.reader.calls).toContain('eventsDelta:https://graph/delta?token=1');
      expect(kept.reader.calls).not.toContain('eventsDelta:fresh');
      expect(stateOf(kept.files)).toMatchObject({ since });
    }

    const everything = await run({ files: { texts } });

    expect(everything.reader.calls).toContain('eventsDelta:fresh');
    expect('since' in stateOf(everything.files)).toBe(false);
  });

  it('a recurring series that began before the day is kept, since it may be running still; a single event before it is not', async () => {
    const series = event('s', 'Weekly sync', '2024-01-08T09:00:00Z', { kind: 'seriesMaster', recurrence: 'every week on Monday' });

    const done = await run({
      since: '2026-09-11',
      reader: {
        changes: [
          { id: 's', removed: false },
          { id: 'b', removed: false },
        ],
        events: { s: series, b: STANDUP },
      },
    });

    expect(done.files.writeLog.filter((path) => path.endsWith('.md'))).toEqual([`${ROOT}/2024-01-08/Weekly sync.md`]);
  });

  it('a dry run reads the delta, says how many events it would write, and writes nothing at all', async () => {
    const done = await run({ dryRun: true });

    expect(done.summary).toEqual({ converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 2 });
    expect(done.files.writeLog).toHaveLength(0);
    expect(done.reader.calls.filter((call) => call.startsWith('event:'))).toHaveLength(0);
  });

  // Graph answers 410 to a cursor whose sync state it no longer keeps. The calendar is read from the
  // start; nothing is compared, since that read reaches only as far back as the day.
  it('a cursor Graph has expired is dropped, and the calendar is read from the start rather than failing the run', async () => {
    const cursor = 'https://graph/delta?token=1';
    const expired = { kind: 'permanent' as const, status: 410, message: 'syncStateNotFound' };

    const done = await run({
      reader: { failCursors: { [cursor]: expired } },
      files: { texts: { [STATE_PATH]: serializeCalendarState(withCursor(emptyCalendarState(), cursor)) } },
    });

    expect(done.reader.calls.filter((call) => call.startsWith('eventsDelta'))).toEqual([`eventsDelta:${cursor}`, 'eventsDelta:fresh']);
    expect(done.logger.calls).toContainEqual({ level: 'warn', event: 'calendar.cursor-expired', meta: {} });
    expect(done.summary.converted).toBe(2);
    expect(stateOf(done.files).deltaLink).toBe('https://graph/delta?token=next');
  });

  it('an expired cursor under a wider day reads the calendar from the start once', async () => {
    const cursor = 'https://graph/delta?token=1';
    const state = { ...withCursor(emptyCalendarState(), cursor), since: '2026-09-11' };

    const done = await run({
      since: '2026-09-01',
      reader: { failCursors: { [cursor]: { kind: 'permanent', status: 410, message: 'syncStateNotFound' } } },
      files: { texts: { [STATE_PATH]: serializeCalendarState(state) } },
    });

    expect(done.reader.calls.filter((call) => call.startsWith('eventsDelta'))).toEqual([`eventsDelta:${cursor}`, 'eventsDelta:fresh']);
    expect(done.ok).toBe(true);
  });

  it('a cursor Graph refuses for a while ends the run without a read from the start', async () => {
    const cursor = 'https://graph/delta?token=1';

    const done = await run({
      reader: { failCursors: { [cursor]: { kind: 'transient', message: 'Graph is busy' } } },
      files: { texts: { [STATE_PATH]: serializeCalendarState(withCursor(emptyCalendarState(), cursor)) } },
    });

    expect(done.error).toEqual({ step: 'eventsDelta', cause: 'transient', message: 'Graph is busy' });
    expect(done.reader.calls).not.toContain('eventsDelta:fresh');
  });

  it('a cursor Graph refuses for another reason ends the run naming the step', async () => {
    const cursor = 'https://graph/delta?token=1';

    const done = await run({
      reader: { failCursors: { [cursor]: { kind: 'permanent', status: 403, message: 'accessDenied' } } },
      files: { texts: { [STATE_PATH]: serializeCalendarState(withCursor(emptyCalendarState(), cursor)) } },
    });

    expect(done.error).toEqual({ step: 'eventsDelta', cause: 'permanent', message: 'accessDenied', status: 403 });
    expect(done.reader.calls).not.toContain('eventsDelta:fresh');
  });

  it('a delta that cannot be read ends the run naming the step', async () => {
    const done = await run({ reader: { failDelta: { kind: 'auth', message: 'sign-in has lapsed' } } });

    expect(done.ok).toBe(false);
    expect(done.error).toEqual({ step: 'eventsDelta', cause: 'auth', message: 'sign-in has lapsed' });
  });

  it('a state file this version cannot read is started over, and a run that found nothing still stamps its own', async () => {
    const restarted = await run({ files: { texts: { [STATE_PATH]: '{"version":99,"source":{"kind":"calendar","id":"calendar","name":"Calendar"}}' } } });
    expect(restarted.summary.converted).toBe(2);
    expect(restarted.logger.calls).toContainEqual({ level: 'warn', event: 'calendar-state.unreadable', meta: { cause: 'state is version 99, not 1' } });

    const garbled = await run({ files: { texts: { [STATE_PATH]: 'not json at all' } } });
    expect(garbled.summary.converted).toBe(2);

    const idle = await run({ reader: { changes: [] } });
    expect(idle.summary.converted).toBe(0);
    expect(stateOf(idle.files).lastRun).toBe('2026-09-12T14:00:00Z');
  });

  it('a state file that cannot be saved stops the run, whether or not there was anything to write', async () => {
    const busy = await run({ files: { failWritesMatching: '.sync-state.json' } });
    expect(busy.ok).toBe(false);
    expect(busy.error?.step).toBe('saveState');

    const idle = await run({ reader: { changes: [] }, files: { failWritesMatching: '.sync-state.json' } });
    expect(idle.ok).toBe(false);
    expect(idle.error?.step).toBe('saveState');
  });

  it('the log names events by id and counts, never by subject, attendee or body', async () => {
    const done = await run({ reader: { failEvents: ['a'] } });

    const logged = JSON.stringify(done.logger.calls);
    expect(logged).not.toContain('Offsite');
    expect(logged).not.toContain('Jane');
    expect(logged).not.toContain('example.com');
  });
});

describe('telling the reader which event is being written', () => {
  it('the counter names each event by its subject, one with none as such, and one it could not read as that', async () => {
    const untitled = event('c', '', '2026-09-11T09:00:00Z');
    const done = await run({
      reader: {
        changes: [
          { id: 'a', removed: false },
          { id: 'b', removed: false },
          { id: 'c', removed: false },
          { id: 'x', removed: false },
        ],
        events: { a: OFFSITE, b: STANDUP, c: untitled },
      },
    });

    expect([...done.progress.steps].sort((left, right) => left.localeCompare(right))).toEqual(['(no subject)', 'an event that could not be read', 'Offsite planning', 'Standup']);
  });
});

// Graph's ids open on the same long run for every attachment an event carries: the mailbox, then
// the event itself. Only the last characters differ. Synthetic, laid out the way Graph lays them.
const GRAPH_PREFIX = 'AAMkADFkNGMyZjdlLTViOGEtNGMzZC05ZTZmLTJhN2I4YzlkMGUxZgBGAAAAAACwcvLpCwN7fRwWojnDQijDaUNxbMFh4btl8KY62myHchIAEA';

const agenda = (tail: string): EventAttachment => ({
  id: `${GRAPH_PREFIX}${tail}`,
  name: 'Agenda.docx',
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size: 4096,
});

const FIRST = agenda('Cnk3tkuMqljwNyG7a6z1x4');
const SECOND = agenda('AWNnqstnpKAXyNqKuVaCzL');
const THIRD = agenda('Cx6ZMkUFvTLaDh-F3PXhmg');

const ATTACHED = `${ROOT}/2026-09-12/Offsite planning.attachments/`;

// How many files in the event's attachment folder hold each attachment's text: one each means every
// attachment landed in a file of its own and none was written over.
const filesHolding = (files: FilesFake, attachments: ReadonlyArray<EventAttachment>): ReadonlyArray<number> => {
  const texts = [...files.written].filter(([path]) => path.startsWith(ATTACHED)).map(([, text]) => text);
  return attachments.map(({ id }) => texts.filter((text) => text.includes(`text of ${id}`)).length);
};

describe('naming the files an event carries', () => {
  it('three attachments named alike on one event land as three files, none written over another', async () => {
    const done = await run({ reader: { attachments: { a: [FIRST, SECOND, THIRD] } } });

    expect(filesHolding(done.files, [FIRST, SECOND, THIRD])).toEqual([1, 1, 1]);
  });

  it('an attachment whose path would run past what Windows accepts lands under a shorter name, its extension kept', async () => {
    const long = { ...FIRST, name: 'Agenda for the offsite in Rotterdam with every session and room.docx' };

    const done = await run({ reader: { attachments: { a: [long] } }, pathBudget: 150 });
    const outputs = stateOf(done.files).events['a']?.outputs ?? [];

    expect(outputs.at(-1)).toStartWith(`${ATTACHED}Agenda for the`);
    expect(outputs.at(-1)).toMatch(/-[0-9a-f]{8}\.md$/);
    expect(outputs.at(-1)?.length ?? 0).toBeLessThanOrEqual(150 - 55);
  });

  it('two attachments whose names differ only in letter case land as two files, since the disk takes them for one', async () => {
    const lower = { ...SECOND, name: 'agenda.docx' };

    const done = await run({ reader: { attachments: { a: [FIRST, lower] } } });

    expect(filesHolding(done.files, [FIRST, lower])).toEqual([1, 1]);
    expect(stateOf(done.files).events['a']?.outputs.filter((path) => path.toLowerCase().endsWith('agenda.docx.md'))).toHaveLength(1);
  });

  // The lookalike's name is read off a first run rather than worked out here, so it is the name the
  // namesake really takes, whatever the suffix is made of.
  it('an attachment named the way its namesake would be suffixed keeps its file, and the namesake lands in another', async () => {
    const probe = await run({ reader: { attachments: { a: [FIRST, SECOND] } } });
    const suffixed = basename(stateOf(probe.files).events['a']?.outputs.at(-1) ?? '', '.md');
    const lookalike = { ...THIRD, name: suffixed };

    const done = await run({ reader: { attachments: { a: [FIRST, lookalike, SECOND] } } });

    expect(suffixed).toStartWith('Agenda.docx-');
    expect(filesHolding(done.files, [FIRST, lookalike, SECOND])).toEqual([1, 1, 1]);
  });

  it('an attachment taken off the event goes to the archive, and a namesake listed after it keeps its file', async () => {
    const before = await run({ reader: { attachments: { a: [FIRST, SECOND, THIRD] } } });
    const [eventFile = '', firstFile = '', secondFile = '', thirdFile = ''] = stateOf(before.files).events['a']?.outputs ?? [];

    const after = await run({
      reader: { changes: [{ id: 'a', removed: false }], events: { a: { ...OFFSITE, lastModified: '2026-09-13T08:00:00Z' } }, attachments: { a: [FIRST, THIRD] } },
      files: { texts: { [STATE_PATH]: before.files.written.get(STATE_PATH) ?? '', [secondFile]: 'the second attachment' } },
    });

    expect(after.files.moves.map(({ from }) => from)).toStrictEqual([secondFile]);
    expect(stateOf(after.files).events['a']?.outputs).toStrictEqual([eventFile, firstFile, thirdFile]);
  });
});

// An attachment that fails says nothing about the one the event held before: that file stays, with
// its link, and the event is written again on the next run for the rest, three runs in all.
describe('an attachment that fails on an event written again', () => {
  const NOTE = `${ROOT}/2026-09-12/Offsite planning.md`;
  const VENUES = `${ROOT}/2026-09-12/Offsite planning.attachments/Venues.xlsx.md`;
  const known = serializeCalendarState(
    withEvent(emptyCalendarState(), 'a', { file: NOTE, lastModified: '2026-09-01T07:00:00Z', subject: 'Offsite planning', outputs: [NOTE, VENUES] })
  );
  const edited = { ...OFFSITE, lastModified: '2026-09-12T07:30:00Z' };
  const held = { [STATE_PATH]: known, [NOTE]: 'the event', [VENUES]: 'the venues as they were' };
  const failing = async (texts: Record<string, string>): ReturnType<typeof run> =>
    run({ reader: { events: { a: edited, b: STANDUP } }, files: { texts, failWritesMatching: 'Venues.xlsx' } });

  it('keeps the earlier file of the attachment and its link, and is named as failed', async () => {
    const done = await failing(held);

    expect(done.files.moves.map((move) => move.from)).not.toContain(VENUES);
    expect(done.files.written.get(VENUES)).toBe('the venues as they were');
    expect(done.files.written.get(NOTE)).toContain('Offsite planning.attachments/Venues.xlsx.md');
    expect(stateOf(done.files).events['a']?.outputs).toEqual([NOTE, VENUES]);
    expect(done.notes.failed.map((note) => note.path)).toEqual(['Offsite planning/Venues.xlsx']);
  });

  it('is written again on the next run, and its attachment lands then', async () => {
    const first = await failing(held);
    const second = await run({ reader: { events: { a: edited, b: STANDUP } }, files: { texts: Object.fromEntries(first.files.written) } });

    expect(second.summary).toMatchObject({ converted: 1, failed: 0 });
    expect(second.files.written.get(VENUES)).toContain('| Venue | Cost |');
    expect(JSON.parse(second.files.written.get(STATE_PATH) ?? '{}').retry).toBeUndefined();
  });

  // A run that cannot fetch the event in between replaces its entry with one of its own.
  it('is still written again when a run in between could not fetch it', async () => {
    const first = await failing(held);
    const second = await run({ reader: { events: { a: edited, b: STANDUP }, failEvents: ['a'] }, files: { texts: Object.fromEntries(first.files.written) } });
    const third = await run({ reader: { events: { a: edited, b: STANDUP } }, files: { texts: Object.fromEntries(second.files.written) } });

    expect(third.files.written.get(VENUES)).toContain('| Venue | Cost |');
  });

  // A cursor held for another reason reads the event again; a fetch of it that fails puts an entry of
  // its own in the ledger, which says nothing of an attachment owed.
  it('an event that owed nothing is not written again after a run that could not fetch it', async () => {
    const first = await run({ reader: { events: { a: edited, b: STANDUP } }, files: { texts: held } });
    const second = await run({ reader: { events: { a: edited, b: STANDUP }, failEvents: ['a'] }, files: { texts: Object.fromEntries(first.files.written) } });
    const third = await run({ reader: { events: { a: edited, b: STANDUP } }, files: { texts: Object.fromEntries(second.files.written) } });

    expect(JSON.parse(second.files.written.get(STATE_PATH) ?? '{}').retry?.a).toBeDefined();
    expect(third.files.writeLog.filter((path) => path.includes('Offsite planning'))).toStrictEqual([]);
  });

  it('still failing on its third run, it is named once as given up, and the fourth run leaves it alone', async () => {
    const first = await failing(held);
    const second = await failing(Object.fromEntries(first.files.written));
    const third = await failing(Object.fromEntries(second.files.written));
    const fourth = await failing(Object.fromEntries(third.files.written));

    expect(third.notes.gaveUp).toEqual([{ path: 'Offsite planning/Venues.xlsx', reason: `cannot write ${VENUES}` }]);
    expect(third.notes.failed).toStrictEqual([]);
    expect(fourth.summary).toMatchObject({ converted: 0, failed: 0 });
  });

  // The name the list would give is out of reach, so a kept file is linked by its own name, and only
  // from the folder the note links into: a file kept in another folder is still kept, unlinked.
  it('whose attachments cannot be listed links each earlier file of its own folder by name, and keeps a file of another folder unlinked', async () => {
    const elsewhere = `${ROOT}/2026-09-01/Offsite planning.attachments/Seating.docx.md`;
    const record = { file: NOTE, lastModified: '2026-09-01T07:00:00Z', subject: 'Offsite planning', outputs: [NOTE, VENUES, elsewhere] };
    const texts = { ...held, [STATE_PATH]: serializeCalendarState(withEvent(emptyCalendarState(), 'a', record)), [elsewhere]: 'the seating plan' };
    const done = await run({ reader: { events: { a: edited, b: STANDUP }, failListing: ['a'] }, files: { texts } });
    const note = done.files.written.get(NOTE) ?? '';

    expect(note).toContain('- [Venues.xlsx](<Offsite planning.attachments/Venues.xlsx.md>)');
    expect(note).not.toContain('Seating');
    expect(stateOf(done.files).events['a']?.outputs).toEqual([NOTE, VENUES, elsewhere]);
  });

  it('a new event whose attachments cannot be listed records its note alone, and owes them to the next run', async () => {
    const done = await run({ reader: { events: { a: OFFSITE, b: STANDUP }, failListing: ['a'] } });
    const stored = JSON.parse(done.files.written.get(STATE_PATH) ?? '{}').events.a;

    expect(stored.outputs).toStrictEqual([`${ROOT}/2026-09-12/Offsite planning.md`]);
    expect(stored.owed).toBe(true);
  });

  it('whose attachments cannot be listed keeps every earlier attachment file, and is written again on the next run', async () => {
    const done = await run({ reader: { events: { a: edited, b: STANDUP }, failListing: ['a'] }, files: { texts: held } });

    expect(done.files.moves.map((move) => move.from)).not.toContain(VENUES);
    expect(stateOf(done.files).events['a']?.outputs).toEqual([NOTE, VENUES]);
    expect(JSON.parse(done.files.written.get(STATE_PATH) ?? '{}').retry?.a).toBeDefined();
    expect(done.files.written.get(NOTE)).toContain('Offsite planning.attachments/Venues.xlsx.md');
  });
});

// A series and its exceptions are one meeting: each note says where the others are, and a note the
// state has moved on from is written again in the same run.
describe('linking a series and its exceptions', () => {
  const MASTER = event('m', 'Monthly review', '2026-01-05T09:00:00Z', { kind: 'seriesMaster', recurrence: 'every month on the first Monday' });
  const MARCH = event('x', 'Monthly review', '2026-03-02T10:00:00Z', { kind: 'exception', seriesMasterId: 'm' });
  const MASTER_NOTE = `${ROOT}/2026-01-05/Monthly review.md`;
  const MARCH_NOTE = `${ROOT}/2026-03-02/Monthly review.md`;
  const recorded = (file: string, from: CalendarEvent, series?: EventRecord['series']): EventRecord => ({
    file,
    lastModified: from.lastModified,
    subject: from.subject,
    outputs: [file],
    ...(series === undefined ? {} : { series }),
    marks: eventMarks(from),
  });
  const seeded = (state: CalendarState): FilesFakeSeed => ({ texts: { [STATE_PATH]: serializeCalendarState(state) } });

  it.each([
    ['the exception', ['x', 'm']],
    ['the series', ['m', 'x']],
  ])('an exception and its series written in one run link to each other when the delta names %s first', async (_first, order) => {
    const done = await run({ reader: { changes: order.map((id) => ({ id, removed: false })), events: { m: MASTER, x: MARCH } }, concurrency: 1 });

    expect(done.files.written.get(MARCH_NOTE)).toContain('Part of the series [Monthly review](<../2026-01-05/Monthly review.md>).');
    expect(done.files.written.get(MASTER_NOTE)).toContain('## Exceptions\n\n- [2026-03-02 Monthly review](<../2026-03-02/Monthly review.md>)');
  });

  it('a series written before is written again when a new exception lands, to list it', async () => {
    const state = withEvent(withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), 'm', recorded(MASTER_NOTE, MASTER, { exceptions: [] }));
    const done = await run({ reader: { changes: [{ id: 'x', removed: false }], events: { m: MASTER, x: MARCH } }, files: seeded(state) });

    expect(done.reader.calls.filter((call) => call.startsWith('event:'))).toStrictEqual(['event:x', 'event:m']);
    expect(done.files.written.get(MASTER_NOTE)).toContain('- [2026-03-02 Monthly review](<../2026-03-02/Monthly review.md>)');
    expect(done.progress.started).toStrictEqual([
      { total: 1, what: 'Calendar' },
      { total: 1, what: 'Calendar' },
    ]);
  });

  // A note that links what the state holds needs nothing: a series read again unchanged is left be,
  // an event of no series keeps no series note, and with no stale note the run starts no second pass.
  it('a series read again unchanged, its note linking what the state holds, is not written again', async () => {
    const state = withEvent(withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), 'm', recorded(MASTER_NOTE, MASTER, { exceptions: [] }));
    const done = await run({
      reader: {
        changes: [
          { id: 'm', removed: false },
          { id: 'b', removed: false },
        ],
        events: { m: MASTER, b: STANDUP },
      },
      files: seeded(state),
    });

    expect(done.files.written.has(MASTER_NOTE)).toBe(false);
    expect(stateOf(done.files).events['b']).not.toHaveProperty('series');
    expect(done.progress.started).toStrictEqual([{ total: 2, what: 'Calendar' }]);
  });

  it('a series is written again without an exception deleted at the source', async () => {
    const state = withEvent(
      withEvent(withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), 'm', recorded(MASTER_NOTE, MASTER, { exceptions: [MARCH_NOTE] })),
      'x',
      recorded(MARCH_NOTE, MARCH, { master: 'm', linked: MASTER_NOTE })
    );
    const done = await run({
      reader: { changes: [{ id: 'x', removed: true }], events: { m: MASTER } },
      files: { texts: { ...seeded(state).texts, [MARCH_NOTE]: 'the exception' } },
    });

    expect(done.files.written.get(MASTER_NOTE)).not.toContain('## Exceptions');
    expect(stateOf(done.files).events['m']).toMatchObject({ series: { exceptions: [] } });
  });

  // A series written before notes linked their series is linked when the calendar is read whole.
  it('links a series and its exception written before this, when the calendar is read whole', async () => {
    const state = withEvent(withEvent(emptyCalendarState(), 'm', recorded(MASTER_NOTE, MASTER)), 'x', recorded(MARCH_NOTE, MARCH));
    const done = await run({
      reader: {
        changes: [
          { id: 'm', removed: false },
          { id: 'x', removed: false },
        ],
        events: { m: MASTER, x: MARCH },
      },
      files: seeded(state),
    });

    expect(done.files.written.get(MARCH_NOTE)).toContain('Part of the series');
    expect(done.files.written.get(MASTER_NOTE)).toContain('## Exceptions');
  });

  // A second try in the same run would spend one of the event's three tries and name it as failed twice.
  it('a series the run could not read is not read again in the run for its links', async () => {
    const state = withEvent(withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), 'm', recorded(MASTER_NOTE, MASTER, { exceptions: [] }));
    const done = await run({
      reader: {
        changes: [
          { id: 'x', removed: false },
          { id: 'm', removed: false },
        ],
        events: { m: MASTER, x: MARCH },
        failEvents: ['m'],
      },
      files: seeded(state),
      concurrency: 1,
    });

    expect(done.reader.calls.filter((call) => call === 'event:m')).toHaveLength(1);
    expect(done.summary.failed).toBe(1);
    expect(stateOf(done.files)).toMatchObject({ retry: { m: { attempts: 1 } } });
  });

  // No run tries a given-up event again until its source changes and the delta names it, and the relink
  // does not either, whether its reads or its writes were given up on.
  it('a series given up on reads is not read again for its links', async () => {
    const tries = { attempts: 3, version: 'unread', name: 'm', reason: 'no such event: m' };
    const state = { ...withEvent(withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), 'm', recorded(MASTER_NOTE, MASTER, { exceptions: [] })), retry: { m: tries } };
    const done = await run({ reader: { changes: [{ id: 'x', removed: false }], events: { m: MASTER, x: MARCH } }, files: seeded(state) });

    expect(done.reader.calls).not.toContain('event:m');
  });

  // A try an earlier run made, which the main pass cleared by reading the event again, holds nothing back.
  it('a series whose read failed in an earlier run, and works in this one, is written again for its links', async () => {
    const tries = { attempts: 1, version: 'unread', name: 'm', reason: 'Graph is busy' };
    const state = { ...withEvent(withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), 'm', recorded(MASTER_NOTE, MASTER, { exceptions: [] })), retry: { m: tries } };
    const done = await run({
      reader: {
        changes: [
          { id: 'm', removed: false },
          { id: 'x', removed: false },
        ],
        events: { m: MASTER, x: MARCH },
      },
      files: seeded(state),
      concurrency: 1,
    });

    expect(done.files.written.get(MASTER_NOTE)).toContain('- [2026-03-02 Monthly review](<../2026-03-02/Monthly review.md>)');
  });

  // A run writes neither an exception before the kept day nor an event given up on, at any version, so
  // reading one again for its links would read it on every run and write nothing. The kept day itself
  // is in reach.
  it('an exception before the kept day, or given up on, is not read again when its series moves', async () => {
    const state = withEvent(
      withEvent(withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), 'm', recorded(MASTER_NOTE, MASTER, { exceptions: [MARCH_NOTE] })),
      'x',
      recorded(MARCH_NOTE, MARCH, { master: 'm', linked: MASTER_NOTE })
    );
    const renamed = { ...MASTER, subject: 'Monthly sync', lastModified: '2026-04-02T00:00:00Z' };
    const reader = { changes: [{ id: 'm', removed: false }], events: { m: renamed, x: MARCH } };
    const tries = { attempts: 3, version: MARCH.lastModified, name: 'Monthly review', reason: 'disk full' };
    const edited = { ...MARCH, lastModified: '2026-03-05T00:00:00Z' };
    const note = { [MASTER_NOTE]: 'the series' };
    const early = await run({ reader, files: { texts: { ...seeded(state).texts, ...note } }, since: '2026-04-01' });
    const onTheDay = await run({ reader, files: { texts: { ...seeded(state).texts, ...note } }, since: '2026-03-02' });
    const givenUp = await run({ reader, files: { texts: { ...seeded({ ...state, retry: { x: tries } }).texts, ...note } } });
    const givenUpLater = await run({
      reader: { ...reader, events: { m: renamed, x: edited } },
      files: { texts: { ...seeded({ ...state, retry: { x: { ...tries, version: edited.lastModified } } }).texts, ...note } },
    });

    expect(early.files.written.has(`${ROOT}/2026-01-05/Monthly sync.md`)).toBe(true);
    expect(early.reader.calls).not.toContain('event:x');
    expect(onTheDay.reader.calls).toContain('event:x');
    expect(givenUp.files.written.has(`${ROOT}/2026-01-05/Monthly sync.md`)).toBe(true);
    expect(givenUp.reader.calls).not.toContain('event:x');
    expect(givenUpLater.reader.calls).not.toContain('event:x');
  });

  // A namesake gone from the series' day frees its plain name, so the relink moves its note, and the
  // files for its attachments are read again into the folder beside the new note.
  it('a series whose note moves when a namesake goes reads its attachments again beside the new note', async () => {
    const carrying = { ...MASTER, hasAttachments: true };
    const NAMESAKE = event('n', 'Monthly review', '2026-01-05T15:00:00Z');
    const suffixed = `${ROOT}/2026-01-05/${freeSegment('Monthly review.md', 'm', (name) => name === 'Monthly review.md')}`;
    const kept = `${suffixed.slice(0, -'.md'.length)}.attachments/Agenda.docx.md`;
    const state = withEvent(withEvent(withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), 'n', recorded(MASTER_NOTE, NAMESAKE)), 'm', {
      ...recorded(suffixed, carrying, { exceptions: [] }),
      outputs: [suffixed, kept],
    });
    const done = await run({
      reader: {
        changes: [
          { id: 'n', removed: true },
          { id: 'x', removed: false },
        ],
        events: { m: carrying, x: MARCH },
        attachments: { m: [{ id: 'att-m', name: 'Agenda.docx', contentType: 'application/msword', size: 1024 }] },
      },
      files: { texts: { ...seeded(state).texts, [MASTER_NOTE]: 'the namesake', [suffixed]: 'the series', [kept]: 'the agenda' } },
    });

    expect(done.reader.calls).toContain('attachments:m');
    expect(done.files.written.get(MASTER_NOTE)).toContain('- [Agenda.docx](<Monthly review.attachments/Agenda.docx.md>)');
  });

  // An event written again for its links alone has not changed, so the files it holds for its
  // attachments are still its own: they are linked again, not listed and converted again.
  it('a series written again for its links alone keeps its attachments without reading them again', async () => {
    const carrying = { ...MASTER, hasAttachments: true };
    const kept = `${ROOT}/2026-01-05/Monthly review.attachments/Agenda.docx.md`;
    const state = withEvent(withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), 'm', {
      ...recorded(MASTER_NOTE, carrying, { exceptions: [] }),
      outputs: [MASTER_NOTE, kept],
    });
    const done = await run({
      reader: {
        changes: [{ id: 'x', removed: false }],
        events: { m: carrying, x: MARCH },
        attachments: { m: [{ id: 'att-m', name: 'Agenda.docx', contentType: 'application/msword', size: 1024 }] },
      },
      files: seeded(state),
    });

    expect(done.reader.calls).not.toContain('attachments:m');
    expect(done.files.written.get(MASTER_NOTE)).toContain('- [Agenda.docx](<Monthly review.attachments/Agenda.docx.md>)');
    expect(stateOf(done.files).events['m']?.outputs).toStrictEqual([MASTER_NOTE, kept]);
  });

  it('a series that began before the kept day is still written again to list a new exception', async () => {
    const state = withEvent(withCursor(emptyCalendarState(), 'https://graph/delta?token=1'), 'm', recorded(MASTER_NOTE, MASTER, { exceptions: [] }));
    const done = await run({ reader: { changes: [{ id: 'x', removed: false }], events: { m: MASTER, x: MARCH } }, files: seeded(state), since: '2026-02-01' });

    expect(done.files.written.get(MASTER_NOTE)).toContain('- [2026-03-02 Monthly review](<../2026-03-02/Monthly review.md>)');
  });

  // A path budget can cut a long id out of a note's file name, and a link still says `event <id>`, as
  // the note's title does.
  it('a series with no subject is linked by its whole id when its file name is cut', async () => {
    const id = `AAMk${'A'.repeat(148)}`;
    const done = await run({
      reader: {
        changes: [
          { id, removed: false },
          { id: 'x', removed: false },
        ],
        events: { [id]: { ...MASTER, id, subject: '' }, x: { ...MARCH, subject: '', seriesMasterId: id } },
      },
      concurrency: 1,
      pathBudget: 230,
    });

    expect(done.files.written.get(`${ROOT}/2026-03-02/event x.md`)).toContain(`Part of the series [event ${id}](`);
  });

  // An event with no subject is headed and filed by its id, and a link to its note reads the same.
  it('a series and an exception with no subject are linked by the names of their notes', async () => {
    const done = await run({
      reader: {
        changes: [
          { id: 'm', removed: false },
          { id: 'x', removed: false },
        ],
        events: { m: { ...MASTER, subject: '' }, x: { ...MARCH, subject: '' } },
      },
      concurrency: 1,
    });

    expect(done.files.written.get(`${ROOT}/2026-03-02/event x.md`)).toContain('Part of the series [event m](<../2026-01-05/event m.md>).');
    expect(done.files.written.get(`${ROOT}/2026-01-05/event m.md`)).toContain('- [2026-03-02 event x](<../2026-03-02/event x.md>)');
  });
});

// A file a source lets go that would not move under the archive leaves the record all the same, so it
// is handed on, and the ledger keeps its move owed.
describe('handing on the files of events that will not move aside', () => {
  const OLD = `${ROOT}/2026-09-05/Offsite planning.md`;
  const CANCELLED = `${ROOT}/2026-09-01/Cancelled call.md`;

  const handing = async (): Promise<ReadonlyArray<string>> => {
    const handed: string[] = [];
    const refiled = withEvent(emptyCalendarState(), 'a', { file: OLD, lastModified: 'older', subject: 'Offsite planning', outputs: [OLD] });
    const state = withEvent(refiled, 'gone', { file: CANCELLED, lastModified: 'x', subject: 'Cancelled call', outputs: [CANCELLED] });
    const syncCalendar = createSyncCalendar({
      reader: createCalendarReaderFake({
        changes: [
          { id: 'a', removed: false },
          { id: 'gone', removed: true },
        ],
        deltaLink: 'https://graph/delta?token=next',
        events: { a: OFFSITE },
      }),
      files: createFilesFake({
        texts: { [STATE_PATH]: serializeCalendarState(state), [OLD]: 'the event as it was', [CANCELLED]: 'the call' },
        failMoveWith: { kind: 'write-failed', path: OLD, message: 'held open' },
      }),
      clock: createClockFake('2026-09-12T14:00:00Z'),
      logger: createLoggerFake(),
      progress: createProgressFake(),
      kbRoot: 'kb',
      timezone: 'UTC',
      writeDown: async (missed) => {
        handed.push(...missed.map((entry) => entry.path));
      },
    });
    await syncCalendar({ dryRun: false, concurrency: 4 });
    return handed;
  };

  it('the earlier file of an event filed under another day is handed on when it will not move aside', async () => {
    expect(await handing()).toContain(OLD);
  });

  it('the file of a deleted event is handed on when it will not move aside', async () => {
    expect(await handing()).toContain(CANCELLED);
  });
});

describe('the first day of a calendar and an all-day event', () => {
  it('an all-day event of that day is written, also when its midnight was given in another zone', async () => {
    const given = (id: string, start: string): CalendarEvent => event(id, `Holiday ${id}`, start, { allDay: true });
    const done = await run({ since: '2026-09-11', reader: { events: { a: given('a', '2026-09-10T16:00:00Z'), b: given('b', '2026-09-09T16:00:00Z') } } });

    expect([...done.files.written.keys()].filter((path) => path.includes('Holiday'))).toEqual([`${ROOT}/2026-09-11/Holiday a.md`]);
  });
});
