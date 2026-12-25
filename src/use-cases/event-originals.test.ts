import { describe, expect, it } from 'bun:test';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import { err, ok } from '../domain/result.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { CalendarReader, EventAttachment } from './ports/calendar-reader.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import type { SourceRun } from './sync-site.ts';

const ROOT = 'kb/Calendar';
const STATE = `${ROOT}/.sync-state.json`;
const NOTE = `${ROOT}/2026-09-12/Offsite.md`;
const FOLDER = `${ROOT}/2026-09-12/Offsite.attachments`;
const BYTES = new TextEncoder().encode('the file');

const OFFSITE: CalendarEvent = {
  id: 'a',
  subject: 'Offsite',
  kind: 'singleInstance',
  start: '2026-09-12T07:00:00Z',
  end: '2026-09-12T08:00:00Z',
  allDay: false,
  cancelled: false,
  organizer: { name: 'Valerie', address: 'me@example.com' },
  attendees: [],
  location: '',
  joinUrl: '',
  webLink: 'https://outlook.office365.com/owa/?itemid=a',
  recurrence: '',
  response: 'organizer',
  categories: [],
  hasAttachments: true,
  lastModified: '2026-09-01T07:00:00Z',
  body: '<p>Agenda</p>',
};
const EDITED = { ...OFFSITE, lastModified: '2026-09-02T07:00:00Z' };

const file = (name: string, id = 'f1'): EventAttachment => ({ id, name, contentType: 'application/octet-stream', size: 8 });

type Ran = { readonly files: FilesFake; readonly outputs: ReadonlyArray<string>; readonly synced: SourceRun | undefined };

const sync = async (attachments: ReadonlyArray<EventAttachment>, seeds: { event?: CalendarEvent; files?: FilesFakeSeed; reader?: Partial<CalendarReader> } = {}): Promise<Ran> => {
  const files = createFilesFake(seeds.files);
  const event = seeds.event ?? OFFSITE;
  const fake = createCalendarReaderFake({ changes: [{ id: 'a', removed: false }], deltaLink: 'next', events: { a: event }, attachments: { a: attachments } });
  const reader: CalendarReader = {
    ...fake,
    attachmentMarkdown: async (eventId, attachmentId, onBytes) => {
      onBytes?.(BYTES);
      return fake.attachmentMarkdown(eventId, attachmentId);
    },
    ...seeds.reader,
  };
  const syncCalendar = createSyncCalendar({
    reader,
    files,
    clock: createClockFake('2026-09-12T14:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
  });
  const result = await syncCalendar({ dryRun: false, concurrency: 1 });
  const state = JSON.parse(files.written.get(STATE) ?? '{}');
  return { files, outputs: state.events?.['a']?.outputs ?? [], synced: result.ok ? result.value : undefined };
};

// The store as a run left it, for the next run.
const after = (ran: Ran): Record<string, string> => ({
  ...Object.fromEntries(ran.files.written),
  ...Object.fromEntries([...ran.files.binary.keys()].map((path) => [path, 'the file'])),
});

const TOO_LARGE = '_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._';

describe('the file itself of an event attachment', () => {
  it.each(['Plan.docx', 'Plan.docm', 'Plan.doc', 'Costs.xlsx', 'Costs.xls'])('%s stays beside its note, which names it', async (name) => {
    const { files, outputs } = await sync([file(name)]);

    expect(files.binary.get(`${FOLDER}/${name}`)).toEqual(BYTES);
    expect(files.written.get(`${FOLDER}/${name}.md`)).toContain(`original: ./${name}`);
    expect(outputs).toEqual([NOTE, `${FOLDER}/${name}.md`, `${FOLDER}/${name}`]);
    expect(files.written.get(NOTE)).toContain(`- [${name}](Offsite.attachments/${name}.md)`);
  });

  it.each(['Notes.txt', 'Map.pdf', 'Small.csv'])('%s has its note only', async (name) => {
    const { files, outputs } = await sync([file(name)]);

    expect(files.binary.size).toBe(0);
    expect(files.written.get(`${FOLDER}/${name}.md`)).not.toContain('original:');
    expect(outputs).toEqual([NOTE, `${FOLDER}/${name}.md`]);
  });

  it('a CSV too large for its note stays, and the note sends the reader to the file beside it', async () => {
    const attachmentMarkdown: CalendarReader['attachmentMarkdown'] = async (_event, _id, onBytes) => (onBytes?.(BYTES), ok(TOO_LARGE));
    const { files, synced } = await sync([file('Big.csv')], { reader: { attachmentMarkdown } });

    expect(files.binary.has(`${FOLDER}/Big.csv`)).toBe(true);
    expect(files.written.get(`${FOLDER}/Big.csv.md`)).toContain('Open the file beside this note to read it.');
    expect(synced?.notes.skipped).toHaveLength(1);
  });

  it('a large CSV whose table version 0.3.0 left out comes with the one-time repair, and is not asked for again', async () => {
    const omitted = "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the guard_";
    let read = 0;
    const attachmentMarkdown: CalendarReader['attachmentMarkdown'] = async (_event, _id, onBytes) => {
      read += 1;
      onBytes?.(BYTES);
      return ok(TOO_LARGE);
    };
    const old = await sync([file('Big.csv')], { reader: { attachmentMarkdown: async () => ok(omitted) } });
    const texts = { ...after(old), [STATE]: JSON.stringify({ ...JSON.parse(old.files.written.get(STATE) ?? '{}'), wholeLists: undefined }) };

    const repaired = await sync([file('Big.csv')], { files: { texts }, reader: { attachmentMarkdown } });
    await sync([file('Big.csv')], { files: { texts: after(repaired) }, reader: { attachmentMarkdown } });

    expect([old.files.binary.size, read]).toEqual([0, 1]);
    expect(repaired.files.binary.get(`${FOLDER}/Big.csv`)).toEqual(BYTES);
    expect(repaired.files.written.get(`${FOLDER}/Big.csv.md`)).toContain('Open the file beside this note to read it.');
  });

  it('two files of one name are both kept, each with its extension', async () => {
    const { files, outputs } = await sync([file('Plan.docx', 'f1'), file('Plan.docx', 'f2')]);
    const originals = [...files.binary.keys()];

    expect(originals).toHaveLength(2);
    expect(originals.every((path) => path.endsWith('.docx'))).toBe(true);
    expect(outputs).toHaveLength(5);
  });

  it('goes to the archive with its note when the event no longer carries it', async () => {
    const first = await sync([file('Plan.docx')]);
    const { files, outputs } = await sync([], { event: EDITED, files: { texts: after(first) } });

    expect(files.moves.map((move) => move.from)).toEqual([`${FOLDER}/Plan.docx.md`, `${FOLDER}/Plan.docx`]);
    expect(outputs).toEqual([NOTE]);
  });

  it('stays, with a link to its note alone, when the list of the files cannot be read', async () => {
    const first = await sync([file('Plan.docx')]);
    const attachments: CalendarReader['attachments'] = async () => err({ kind: 'transient', message: 'busy' });
    const { files, outputs } = await sync([], { event: EDITED, files: { texts: after(first) }, reader: { attachments } });

    expect(files.moves).toStrictEqual([]);
    expect(outputs).toEqual([NOTE, `${FOLDER}/Plan.docx.md`, `${FOLDER}/Plan.docx`]);
    expect(files.written.get(NOTE)?.match(/^- \[/gm)).toHaveLength(1);
  });

  it('stays as it was when a later read of it fails', async () => {
    const first = await sync([file('Plan.docx')]);
    const attachmentMarkdown: CalendarReader['attachmentMarkdown'] = async () => err({ kind: 'transient', message: 'busy' });
    const { files, outputs, synced } = await sync([file('Plan.docx')], { event: EDITED, files: { texts: after(first) }, reader: { attachmentMarkdown } });

    expect(files.moves).toStrictEqual([]);
    expect(outputs).toEqual([NOTE, `${FOLDER}/Plan.docx.md`, `${FOLDER}/Plan.docx`]);
    expect(synced?.notes.failed).toEqual([{ path: 'Offsite/Plan.docx', reason: 'busy' }]);
  });

  it('that the disk refuses leaves the note, is named, and comes with the next run', async () => {
    const first = await sync([file('Plan.docx')], { files: { failByteWritesMatching: 'Plan.docx' } });
    const second = await sync([file('Plan.docx')], { files: { texts: after(first) } });

    expect(first.files.written.get(`${FOLDER}/Plan.docx.md`)).not.toContain('original:');
    expect(first.outputs).toEqual([NOTE, `${FOLDER}/Plan.docx.md`]);
    expect(first.synced?.notes.failed).toEqual([{ path: 'Offsite/Plan.docx', reason: `the file could not be kept: cannot write ${FOLDER}/Plan.docx` }]);
    expect(second.outputs).toEqual([NOTE, `${FOLDER}/Plan.docx.md`, `${FOLDER}/Plan.docx`]);
  });

  it('whose new version the disk refuses, a file open in Word, stays on record as it was', async () => {
    const first = await sync([file('Plan.docx')]);
    const { files, outputs, synced } = await sync([file('Plan.docx')], { event: EDITED, files: { texts: after(first), failByteWritesMatching: 'Plan.docx' } });

    expect(files.moves).toStrictEqual([]);
    expect(outputs).toEqual([NOTE, `${FOLDER}/Plan.docx.md`, `${FOLDER}/Plan.docx`]);
    expect(synced?.notes.failed).toHaveLength(1);
  });

  it('is on record also when its note could not be written', async () => {
    const { outputs, synced } = await sync([file('Plan.docx')], { files: { failWritesMatching: 'Plan.docx.md' } });

    expect(outputs).toEqual([NOTE, `${FOLDER}/Plan.docx`]);
    expect(synced?.notes.failed).toHaveLength(1);
  });
});
