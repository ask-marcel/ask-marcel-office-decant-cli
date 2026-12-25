import { describe, expect, it } from 'bun:test';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf, killedAfter } from '../test-helpers/killed-files.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { Files } from './ports/files.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import type { SourceRun } from './sync-site.ts';

const STATE = 'kb/Calendar/.sync-state.json';
const FOLDER = 'kb/Calendar/2026-09-12/Offsite.attachments';
const FIRST_DAY = '2026-09-10T10:00:00Z';
const UPDATE = '2026-09-11T10:00:00Z';

const OFFSITE: CalendarEvent = {
  id: 'a',
  subject: 'Offsite',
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
};

const NAMES = ['Seats.csv', 'Talk.msg', 'Plan.docx', 'Costs.xlsx'];
const CUT: Readonly<Record<string, string>> = {
  'Seats.csv': "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the guard_",
  'Talk.msg': 'Yes.\n\n[Quoted reply chain removed — pass --keep-quoted true to include it]',
};
const WHOLE: Readonly<Record<string, string>> = {
  'Seats.csv': '_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._',
  'Talk.msg': 'Yes.\n\n> Shall we meet?',
};

// One run on this disk. Version 0.3.0 cut two of the notes and kept no file beside a note.
const sync = async (files: Files, now: string, by030 = false, since?: string): Promise<Result<SourceRun, StepError>> => {
  const fake = createCalendarReaderFake({
    changes: by030 ? [{ id: 'a', removed: false }] : [],
    deltaLink: by030 ? 'first' : 'next',
    events: { a: OFFSITE },
    attachments: { a: NAMES.map((name) => ({ id: name, name, contentType: '', size: 10 })) },
    markdown: by030 ? CUT : WHOLE,
  });
  return createSyncCalendar({
    reader: {
      ...fake,
      attachmentMarkdown: async (eventId, name, onBytes) => {
        if (!by030) onBytes?.(new TextEncoder().encode(name));
        return fake.attachmentMarkdown(eventId, name);
      },
    },
    files,
    clock: createClockFake(now),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
  })({ dryRun: false, concurrency: 1, since, recordChanges: async () => ok(undefined) });
};

const stateOf = (files: FilesFake): Readonly<Record<string, unknown>> => JSON.parse(files.written.get(STATE) ?? '{}');

const leftBy030 = async (): Promise<FilesFake> => {
  const files = createFilesFake();
  await sync(files, FIRST_DAY, true);
  files.written.set(STATE, JSON.stringify({ ...stateOf(files), wholeLists: undefined }));
  return files;
};

// A killed run may have no report, and the next one tells of itself only.
const REPORT = 'kb/Calendar/_sync-report.md';

type Holds = { readonly texts: Readonly<Record<string, string>>; readonly originals: ReadonlyArray<string> };

const holds = (files: FilesFake): Holds => ({
  texts: Object.fromEntries([...files.written].filter(([path]) => path !== REPORT)),
  originals: [...files.binary.keys()].toSorted(compareText),
});

describe('the repair of a meeting whose notes version 0.3.0 cut, when the run is killed', () => {
  it('ends after the next run as if the run was not killed, whatever write was the last', async () => {
    const start = await leftBy030();
    const whole = copyOf(start);
    const counting = killedAfter(whole, Infinity);
    await sync(counting.files, UPDATE);
    await sync(whole, UPDATE);
    expect([...whole.binary.keys()].toSorted(compareText)).toEqual(['Costs.xlsx', 'Plan.docx', 'Seats.csv'].map((name) => `${FOLDER}/${name}`));
    expect(stateOf(whole)).toMatchObject({ events: { a: { outputs: expect.arrayContaining([...whole.binary.keys()]) } } });

    for (let last = 1; last < counting.writes(); last += 1) {
      const files = copyOf(start);
      await sync(killedAfter(files, last).files, UPDATE).catch(() => undefined);
      await sync(files, UPDATE);
      expect({ last, ...holds(files) }).toEqual({ last, ...holds(whole) });
    }
  });

  it('is written in the state before the first file, with the cursor and the last run as they were', async () => {
    const files = await leftBy030();
    const before = stateOf(files);

    await sync(killedAfter(files, 1).files, UPDATE).catch(() => undefined);

    expect(files.binary.size).toBe(0);
    expect(stateOf(files)).toMatchObject({ lastRun: before['lastRun'], deltaLink: 'first', wholeLists: true, events: { a: { owed: true } } });
  });

  it('keeps the mark of a prune when the run reaches further back and is killed before it read so far', async () => {
    const files = await leftBy030();
    files.written.set(STATE, JSON.stringify({ ...stateOf(files), since: '2026-09-01', prunedBefore: '2026-09-05' }));

    await sync(killedAfter(files, 1).files, UPDATE, false, '2026-01-01').catch(() => undefined);

    expect(stateOf(files)).toMatchObject({ since: '2026-09-01', prunedBefore: '2026-09-05', deltaLink: 'first', events: { a: { owed: true } } });
  });

  it('starts with no file when the disk does not take that state, and says why', async () => {
    const start = await leftBy030();
    const files = copyOf(start, { failWritesMatching: '.sync-state.json' });

    expect(await sync(files, UPDATE)).toEqual({ ok: false, error: { step: 'saveState', cause: 'write-failed', message: `cannot write ${STATE}` } });
    expect(files.binary.size).toBe(0);
    expect(files.writeLog).toHaveLength(0);
  });

  it('writes no state before the files of a run that has no meeting to repair', async () => {
    const files = await leftBy030();
    await sync(files, UPDATE);
    files.writeLog.length = 0;

    await sync(files, UPDATE);

    expect(files.writeLog.filter((path) => path === STATE)).toHaveLength(1);
  });
});
