import { describe, expect, it } from 'bun:test';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import type { Change } from '../domain/change-row.ts';
import { err, ok } from '../domain/result.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import type { CalendarReaderSeed } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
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
});
