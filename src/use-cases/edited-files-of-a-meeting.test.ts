import { describe, expect, it } from 'bun:test';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { MEETING } from '../test-helpers/repair-world.ts';
import { createNoteTexts } from './note-texts.ts';
import { createOldCopies } from './old-copies.ts';
import type { Files } from './ports/files.ts';
import { createRepairs } from './repairs.ts';
import { withSteadyWrites } from './steady-files.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import type { SourceRun } from './sync-site.ts';
import { createWordGuard } from './word-guard.ts';

const FOLDER = 'kb/Calendar/2026-09-12/Offsite.attachments';
const PLAN = `${FOLDER}/Plan.docx`;
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const asideOf = (path: string, day: string): string => path.replace('kb/', `kb/_archive/2026-09-${day}/`);

// One run on that day. The text and the bytes of each file of the meeting name the version.
const sync = async (disk: Files, day: string, version: string, names: ReadonlyArray<string> = ['Plan.docx']): Promise<SourceRun> => {
  const event: CalendarEvent = { ...MEETING, lastModified: `2026-09-${version}T07:00:00Z` };
  const fake = createCalendarReaderFake({
    changes: [{ id: 'e1', removed: false }],
    deltaLink: 'next',
    events: { e1: event },
    attachments: { e1: names.map((name) => ({ id: name, name, contentType: '', size: 8 })) },
    markdown: Object.fromEntries(names.map((name) => [name, `The text of ${version}.`])),
  });
  const [clock, repairs, logger] = [createClockFake(`2026-09-${day}T10:00:00Z`), createRepairs(), createLoggerFake()];
  const texts = createNoteTexts({ files: disk, kbRoot: 'kb', logger, now: () => 0 });
  const words = createWordGuard({ texts, copyOf: createOldCopies({ files: disk, clock, kbRoot: 'kb', repairs }), kbRoot: 'kb' });
  const ran = await createSyncCalendar({
    reader: {
      ...fake,
      attachmentMarkdown: async (eventId, attachmentId, onBytes) => {
        onBytes?.(bytes(`the file of ${version}`));
        return fake.attachmentMarkdown(eventId, attachmentId);
      },
    },
    files: withSteadyWrites(disk, { clock, kbRoot: 'kb', repairs, words }),
    clock,
    logger,
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
  })({ dryRun: false, concurrency: 1 });
  await texts.save();
  if (!ran.ok) throw new Error('the run ended with an error');
  return ran.value;
};

// A disk that takes no copy of a changed file.
const full = (disk: FilesFake): Files => ({
  ...disk,
  writeBytes: async (path, held) => (path.includes('/_archive/') ? { ok: false, error: { kind: 'write-failed', path, message: 'the disk is full' } } : disk.writeBytes(path, held)),
});

const holding = async (): Promise<FilesFake> => {
  const disk = createFilesFake();
  await sync(disk, '10', '01');
  disk.binary.set(PLAN, bytes('mine'));
  return disk;
};

describe('a Word file of a meeting that somebody changed in the copy', () => {
  it('is in a copy as it was, when the meeting changes', async () => {
    const disk = await holding();
    await sync(disk, '11', '02');

    expect(disk.binary.get(asideOf(PLAN, '11'))).toEqual(bytes('mine'));
    expect(disk.binary.get(PLAN)).toEqual(bytes('the file of 02'));
    expect(disk.written.get(`${PLAN}.md`)).toContain('The text of 02.');
  });

  it('stays with its note when the disk takes no copy, is named, and the next run brings the new file and its note together', async () => {
    const disk = await holding();
    const note = disk.written.get(`${PLAN}.md`);
    const ran = await sync(full(disk), '11', '02');

    expect(ran.notes.failed).toEqual([{ path: 'Offsite/Plan.docx', reason: 'the file could not be kept: the disk is full' }]);
    expect([disk.binary.get(PLAN), disk.written.get(`${PLAN}.md`)]).toEqual([bytes('mine'), note]);
    expect(disk.moves).toStrictEqual([]);
    expect(disk.written.get('kb/Calendar/2026-09-12/Offsite.md')).toContain('Offsite.attachments/Plan.docx.md');

    const next = await sync(disk, '12', '02');
    expect(next.notes.failed).toStrictEqual([]);
    expect(disk.binary.get(asideOf(PLAN, '12'))).toEqual(bytes('mine'));
    expect(disk.binary.get(PLAN)).toEqual(bytes('the file of 02'));
    expect(disk.written.get(`${PLAN}.md`)).toContain('The text of 02.');
  });

  it('does not hold back another file of the meeting, one that was there and one that is new', async () => {
    const disk = createFilesFake();
    await sync(disk, '10', '01', ['Plan.docx', 'Costs.xlsx']);
    disk.binary.set(PLAN, bytes('mine'));
    const ran = await sync(full(disk), '11', '02', ['Plan.docx', 'Costs.xlsx', 'New.docx']);

    expect(ran.notes.failed.map(({ path }) => path)).toEqual(['Offsite/Plan.docx']);
    expect(disk.binary.get(PLAN)).toEqual(bytes('mine'));
    for (const name of ['Costs.xlsx', 'New.docx']) {
      expect(disk.binary.get(`${FOLDER}/${name}`)).toEqual(bytes('the file of 02'));
      expect(disk.written.get(`${FOLDER}/${name}.md`)).toContain('The text of 02.');
    }
  });

  it('stays with its note also after three refused tries, and comes when the meeting changes again', async () => {
    const disk = await holding();
    const note = disk.written.get(`${PLAN}.md`);
    for (const day of ['11', '12', '13', '14']) {
      await sync(full(disk), day, '02');
      expect([disk.binary.get(PLAN), disk.written.get(`${PLAN}.md`)]).toEqual([bytes('mine'), note]);
    }
    expect(disk.moves).toStrictEqual([]);
    await sync(disk, '15', '03');

    expect(disk.binary.get(asideOf(PLAN, '15'))).toEqual(bytes('mine'));
    expect(disk.binary.get(PLAN)).toEqual(bytes('the file of 03'));
    expect(disk.written.get(`${PLAN}.md`)).toContain('The text of 03.');
  });

  it('that never came leaves its note alone, and that note gets the new text when the file is refused again', async () => {
    const disk = createFilesFake({ failByteWritesMatching: 'Plan.docx' });
    await sync(disk, '10', '01');
    const ran = await sync(disk, '11', '02');

    expect(ran.notes.failed).toHaveLength(1);
    expect(disk.written.get(`${PLAN}.md`)).toContain('The text of 02.');
    expect(disk.written.get(`${PLAN}.md`)).not.toContain('original:');
  });
});
