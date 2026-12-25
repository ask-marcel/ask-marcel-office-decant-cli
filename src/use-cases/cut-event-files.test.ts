import { describe, expect, it } from 'bun:test';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import type { Change } from '../domain/change-row.ts';
import { parseCalendarState, serializeCalendarState } from '../domain/calendar-state.ts';
import { err, ok } from '../domain/result.ts';
import { UNREAD } from '../domain/retry-ledger.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import type { CalendarReaderSeed } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { emptyCalendarState } from '../domain/calendar-state.ts';
import { withWholeLists } from './find-cut-events.ts';
import { createLastTries } from './last-tries.ts';
import type { EventAttachment } from './ports/calendar-reader.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import type { SourceRun } from './sync-site.ts';

const STATE_PATH = 'kb/Calendar/.sync-state.json';
const FOLDER = 'kb/Calendar/2026-09-12/Offsite.attachments';

const event = (id: string, subject: string): CalendarEvent => ({
  id,
  subject,
  kind: 'singleInstance',
  start: '2026-09-12T07:00:00Z',
  end: '2026-09-12T08:00:00Z',
  allDay: false,
  cancelled: false,
  organizer: undefined,
  attendees: [],
  location: '',
  joinUrl: '',
  webLink: '',
  recurrence: '',
  response: 'accepted',
  categories: [],
  hasAttachments: true,
  lastModified: '2026-09-01T07:00:00Z',
  body: '',
});

const file = (name: string, contentType = ''): EventAttachment => ({ id: `id-${name}`, name, contentType, size: 10 });

const EVENTS = { a: event('a', 'Offsite') };
const PLAN = file('Plan.docx');
const COSTS = file('Costs.xlsx');

// `refuseLists` has each list of files refused for a reason that is not a busy source.
type Seed = CalendarReaderSeed & { readonly refuseLists?: boolean };

type Ran = { readonly run: SourceRun; readonly calls: ReadonlyArray<string>; readonly rows: ReadonlyArray<Change> };

const sync = async (files: FilesFake, now: string, { refuseLists, ...seed }: Seed, dryRun = false, pathBudget?: number): Promise<Ran> => {
  const fake = createCalendarReaderFake({ events: EVENTS, deltaLink: 'next', ...seed });
  const reader = refuseLists !== true ? fake : { ...fake, attachments: async (): ReturnType<typeof fake.attachments> => err({ kind: 'permanent', message: 'ErrorAccessDenied' }) };
  const rows: Change[] = [];
  const done = await createSyncCalendar({
    reader,
    files,
    clock: createClockFake(now),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    pathBudget,
    lastTries: createLastTries(async (work) => work()),
  })({
    dryRun,
    concurrency: 2,
    recordChanges: async (given) => {
      rows.push(...given);
      return ok(undefined);
    },
  });
  if (!done.ok) throw new Error(done.error.message);
  return { run: done.value, calls: fake.calls.filter((call) => !call.startsWith('occurrences') && !call.startsWith('eventsDelta')), rows };
};

const stateOf = (files: FilesFake): Record<string, unknown> => JSON.parse(files.written.get(STATE_PATH) ?? '');

// The copy as version 0.3.0 left it: it holds what the first page listed, and says nothing of the lists.
const leftBy030 = async (attachments: CalendarReaderSeed['attachments'], events: CalendarReaderSeed['events'] = EVENTS): Promise<FilesFake> => {
  const files = createFilesFake();
  await sync(files, '2026-09-10T10:00:00Z', { changes: Object.keys(events).map((id) => ({ id, removed: false })), events, attachments });
  files.written.set(STATE_PATH, JSON.stringify({ ...stateOf(files), wholeLists: undefined }));
  return files;
};

const filesIn = (files: FilesFake): ReadonlyArray<string> => [...files.written.keys()].filter((path) => path.startsWith(`${FOLDER}/`)).map((path) => path.slice(FOLDER.length + 1));

describe('the list of files of an event that version 0.3.0 read only the first page of', () => {
  it('is read whole one time, and the file after the page comes in the same run with no row in the change file', async () => {
    const files = await leftBy030({ a: [PLAN] });

    const first = await sync(files, '2026-09-11T10:00:00Z', { attachments: { a: [PLAN, COSTS] } });

    expect(filesIn(files)).toEqual(['Plan.docx.md', 'Costs.xlsx.md']);
    expect(files.written.get('kb/Calendar/2026-09-12/Offsite.md')).toContain('Costs.xlsx.md');
    expect([first.run.summary.failed, first.rows.length, files.moves.length]).toEqual([0, 0, 0]);
    expect(stateOf(files)).toMatchObject({ wholeLists: true });
    expect(stateOf(files)['retry']).toBeUndefined();
    expect((await sync(files, '2026-09-12T10:00:00Z', { attachments: { a: [PLAN, COSTS] } })).calls).toStrictEqual([]);
  });

  it.each([
    ['the copy holds each file', []],
    ['the rest is a picture', [file('photo.PNG')]],
    ['the rest is a picture by its type alone', [file('photo', 'Image/HEIC')]],
    ['the rest is an archive', [file('old.zip')]],
    ['the rest is an archive by its type alone', [file('old', 'application/zip')]],
  ])('costs one question and no file when %s', async (_, rest) => {
    const files = await leftBy030({ a: [PLAN, PLAN] });

    const first = await sync(files, '2026-09-11T10:00:00Z', { attachments: { a: [PLAN, PLAN, ...rest] } });

    expect([first.calls, first.run.summary.converted, first.run.summary.failed]).toEqual([['attachments:a'], 0, 0]);
    expect((await sync(files, '2026-09-12T10:00:00Z', {})).calls).toStrictEqual([]);
  });

  it('is not asked for when the copy holds no file of the event', async () => {
    const files = await leftBy030({ b: [PLAN] }, { a: event('a', 'Offsite'), b: event('b', 'Standup') });

    expect((await sync(files, '2026-09-11T10:00:00Z', { attachments: { b: [PLAN] } })).calls).toStrictEqual(['attachments:b']);
  });

  it('is not asked for in a copy that this version made', async () => {
    const files = createFilesFake();
    await sync(files, '2026-09-10T10:00:00Z', { changes: [{ id: 'a', removed: false }], attachments: { a: [PLAN] } });

    expect((await sync(files, '2026-09-11T10:00:00Z', { attachments: { a: [PLAN] } })).calls).toStrictEqual([]);
  });

  it('is not asked for in a dry run, which leaves it to the next run', async () => {
    const files = await leftBy030({ a: [PLAN] });

    expect((await sync(files, '2026-09-11T10:00:00Z', {}, true)).calls).toStrictEqual([]);
    expect((await sync(files, '2026-09-11T11:00:00Z', { attachments: { a: [PLAN] } })).calls).toStrictEqual(['attachments:a']);
  });

  it('is not asked for by a command that only saves the state, which leaves it to the next run', async () => {
    const files = await leftBy030({ a: [PLAN] });
    const state = parseCalendarState(stateOf(files));
    files.written.set(STATE_PATH, state.ok ? serializeCalendarState(state.value) : '');

    expect((await sync(files, '2026-09-11T10:00:00Z', { attachments: { a: [PLAN] } })).calls).toStrictEqual(['attachments:a']);
  });

  it('finds a file whose name was cut for its length', async () => {
    const files = createFilesFake();
    const long = file(`${'Plan '.repeat(30)}.docx`);
    await sync(files, '2026-09-10T10:00:00Z', { changes: [{ id: 'a', removed: false }], attachments: { a: [long] } }, false, 120);
    files.written.set(STATE_PATH, JSON.stringify({ ...stateOf(files), wholeLists: undefined }));

    const ran = await sync(files, '2026-09-11T10:00:00Z', { attachments: { a: [long] } }, false, 120);

    expect(ran.calls).toStrictEqual(['attachments:a']);
  });

  it('is not asked for when the event is deleted', async () => {
    const files = await leftBy030({ a: [PLAN] });

    const ran = await sync(files, '2026-09-11T10:00:00Z', { changes: [{ id: 'a', removed: true }] });

    expect([ran.calls, ran.run.summary.archived]).toEqual([[], 1]);
  });

  it('waits for the next run when Microsoft is busy, with one line in the report, and the files of the event stay', async () => {
    const files = await leftBy030({ a: [PLAN] });

    const first = await sync(files, '2026-09-11T10:00:00Z', { failListing: ['a'] });

    expect(first.calls).toStrictEqual(['attachments:a']);
    expect([first.run.summary.failed, first.run.notes.failed]).toEqual([
      1,
      [{ path: 'attachments', reason: 'Microsoft 365 was busy: the list of files of 1 of the events of version 0.3.0 is not read yet, and some of their files can be missing' }],
    ]);
    expect([filesIn(files), stateOf(files)['unlisted'], stateOf(files)['wholeLists']]).toEqual([['Plan.docx.md'], ['a'], undefined]);
    const next = await sync(files, '2026-09-11T11:00:00Z', { attachments: { a: [PLAN, COSTS] } });
    expect([filesIn(files).length, next.run.summary.failed, stateOf(files)['wholeLists']]).toEqual([2, 0, true]);
  });

  it('is not asked for of each event when Microsoft is busy, and later runs ask only for those not read', async () => {
    const events = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => [id, event(id, `Meeting ${id}`)]));
    const attachments = Object.fromEntries(Object.keys(events).map((id) => [id, [PLAN]]));
    const files = await leftBy030(attachments, events);

    const first = await sync(files, '2026-09-11T10:00:00Z', { events, attachments, failListing: ['b', 'c', 'd', 'e', 'f', 'g'] });

    expect(first.calls).toEqual(['a', 'b', 'c', 'd'].map((id) => `attachments:${id}`));
    expect(first.run.notes.failed.map((entry) => entry.reason)).toEqual([expect.stringContaining('of 6 of the events')]);
    const next = await sync(files, '2026-09-11T11:00:00Z', { events, attachments });
    expect(next.calls).toEqual(['b', 'c', 'd', 'e', 'f', 'g'].map((id) => `attachments:${id}`));
  });

  it('is not asked for of an event that went while its list was not read', async () => {
    const files = await leftBy030({ a: [PLAN] });
    await sync(files, '2026-09-11T10:00:00Z', { changes: [{ id: 'a', removed: true }] });
    files.written.set(STATE_PATH, JSON.stringify({ ...stateOf(files), wholeLists: undefined, unlisted: ['a'] }));

    expect((await sync(files, '2026-09-11T11:00:00Z', {})).calls).toStrictEqual([]);
    expect(stateOf(files)).toMatchObject({ wholeLists: true });
  });

  it('is named by the subject of the event when Microsoft gives neither the list nor the event', async () => {
    const files = await leftBy030({ a: [PLAN] });

    const ran = await sync(files, '2026-09-11T10:00:00Z', { refuseLists: true, failEvents: ['a'] });

    expect([...ran.run.notes.failed, ...ran.run.notes.givenUp].map((entry) => entry.path)).toContain('Offsite');
    expect([...ran.run.notes.failed, ...ran.run.notes.givenUp].map((entry) => entry.path)).not.toContain('a');
  });

  it('has only the event that lacks a file written again', async () => {
    const events = { a: event('a', 'Offsite'), b: event('b', 'Standup') };
    const files = await leftBy030({ a: [PLAN], b: [PLAN] }, events);

    const first = await sync(files, '2026-09-11T10:00:00Z', { events, attachments: { a: [PLAN, COSTS], b: [PLAN] } });

    expect([first.run.summary.converted, filesIn(files).length]).toEqual([1, 2]);
  });

  it('is asked for one time a day while it is refused for another reason, named by the event, and its files stay', async () => {
    const files = await leftBy030({ a: [PLAN] });
    const refused = { refuseLists: true };

    const first = await sync(files, '2026-09-11T10:00:00Z', refused);

    expect(first.run.notes.gaveUp?.map((entry) => entry.path)).toEqual(['Offsite/attachments']);
    expect([filesIn(files), files.moves.length, stateOf(files)['wholeLists']]).toEqual([['Plan.docx.md'], 0, true]);
    expect((await sync(files, '2026-09-11T11:00:00Z', refused)).calls).toStrictEqual([]);
    const next = await sync(files, '2026-09-12T10:00:00Z', { attachments: { a: [PLAN, COSTS] } });
    expect([filesIn(files).length, next.run.notes.givenUp.length]).toEqual([2, 0]);
  });

  it('leaves the count of an event that is being tried already', async () => {
    const files = await leftBy030({ a: [PLAN] });
    const entry = { attempts: 1, version: UNREAD, name: 'Offsite', reason: 'busy' };
    files.written.set(STATE_PATH, JSON.stringify({ ...stateOf(files), retry: { a: entry } }));

    await sync(files, '2026-09-11T10:00:00Z', { attachments: { a: [PLAN, COSTS] }, failEvents: ['a'] });

    expect(stateOf(files)).toMatchObject({ events: { a: { owed: true } }, retry: { a: { attempts: 2, version: UNREAD } } });
    await sync(files, '2026-09-12T10:00:00Z', { attachments: { a: [PLAN, COSTS] } });
    expect(filesIn(files)).toHaveLength(2);
  });

  it('is not asked for a second time when the event already owes a file', async () => {
    const files = await leftBy030({ a: [PLAN] });
    const state = stateOf(files) as { events: Record<string, object> };
    files.written.set(
      STATE_PATH,
      JSON.stringify({ ...state, events: { a: { ...state.events['a'], owed: true } }, retry: { a: { attempts: 1, version: '2026-09-01T07:00:00Z', name: 'x', reason: 'busy' } } })
    );

    const ran = await sync(files, '2026-09-11T10:00:00Z', { attachments: { a: [PLAN, COSTS] } });

    expect(ran.calls.filter((call) => call === 'attachments:a')).toHaveLength(1);
    expect(filesIn(files)).toHaveLength(2);
  });
});

const QUOTED = 'Yes.\n\n[Quoted reply chain removed — pass --keep-quoted true to include it]';
const TABLE = "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the guard_";
const LARGE = '_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._';
const TALK = file('Talk.msg');
const SEATS = file('Seats.csv');
const ONE = '1 file of Calendar, copied before, lacked a part of its text or could not be read well. It was read again.';

// The copy as version 0.3.0 left it, with these words in the note of each file.
const cutBy030 = async (words: Readonly<Record<string, string>>): Promise<FilesFake> => {
  const files = createFilesFake();
  const attachments = { a: Object.keys(words).map((name) => file(name)) };
  const markdown = Object.fromEntries(Object.entries(words).map(([name, text]) => [`id-${name}`, text]));
  await sync(files, '2026-09-10T10:00:00Z', { changes: [{ id: 'a', removed: false }], attachments, markdown });
  files.written.set(STATE_PATH, JSON.stringify({ ...stateOf(files), wholeLists: undefined }));
  return files;
};

describe('a file of an event whose note version 0.3.0 cut', () => {
  it('is read again one time, and the run says it with no row in the change file', async () => {
    const files = await cutBy030({ 'Talk.msg': QUOTED });
    const seed = { attachments: { a: [TALK] }, markdown: { 'id-Talk.msg': 'Yes.\n\n> Shall we meet?' } };

    const first = await sync(files, '2026-09-11T10:00:00Z', seed);

    expect(files.written.get(`${FOLDER}/Talk.msg.md`)).toContain('> Shall we meet?');
    expect([first.run.remark, first.rows.length, files.moves.length]).toEqual([ONE, 0, 0]);
    const second = await sync(files, '2026-09-12T10:00:00Z', seed);
    expect([second.calls.length, second.run.remark]).toEqual([0, undefined]);
  });

  it('is named with the way to its table when it is a large CSV that did not come with its text', async () => {
    const files = await cutBy030({ 'Seats.csv': TABLE });

    const first = await sync(files, '2026-09-11T10:00:00Z', { attachments: { a: [SEATS] }, markdown: { 'id-Seats.csv': LARGE } });

    expect(files.written.get(`${FOLDER}/Seats.csv.md`)).toContain('Open the file itself to read it.');
    expect(first.run.notes.skipped).toEqual([
      { path: 'Offsite/Seats.csv, the table (about 60,006 cells)', reason: 'its note was written without it, since it is too large: open the file itself to read it' },
    ]);
    expect([first.run.remark, first.run.summary.failed]).toEqual([undefined, 0]);
  });

  it('keeps its note and is named while Microsoft refuses it, and comes later', async () => {
    const files = await cutBy030({ 'Talk.msg': QUOTED });

    const first = await sync(files, '2026-09-11T10:00:00Z', { attachments: { a: [TALK] }, refuseLists: true });

    expect(files.written.get(`${FOLDER}/Talk.msg.md`)).toContain('[Quoted reply chain removed');
    expect(first.run.notes.gaveUp?.map((entry) => entry.path)).toEqual(['Offsite/attachments']);
    await sync(files, '2026-09-12T10:00:00Z', { attachments: { a: [TALK] }, markdown: { 'id-Talk.msg': 'Yes.\n\n> Shall we meet?' } });
    expect(files.written.get(`${FOLDER}/Talk.msg.md`)).toContain('> Shall we meet?');
  });

  it('stands in the state by its event and its name until it was asked for', async () => {
    const files = await cutBy030({ 'Talk.msg': QUOTED });
    const parsed = parseCalendarState(stateOf(files));
    const state = parsed.ok ? parsed.value : emptyCalendarState();

    const looked = await withWholeLists({ files, reader: createCalendarReaderFake() }, state, new Set(), 1);

    expect(looked.state.retry?.['a']).toMatchObject({ name: 'Offsite/Talk.msg', reason: 'an earlier version left out a part of its text' });
  });
});
