import { describe, expect, it } from 'bun:test';
import type { ChatMessage } from '../domain/chat-message.ts';
import { dayHash, dayIds } from '../domain/chat-state.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { writeDay } from './chat-day.ts';
import type { DayDone } from './chat-day.ts';
import { createConvertFile } from './convert-file.ts';
import { createNoteTexts } from './note-texts.ts';
import type { NoteTexts } from './note-texts.ts';
import { createOldCopies } from './old-copies.ts';
import type { Files } from './ports/files.ts';
import { createRepairs } from './repairs.ts';
import type { Repairs } from './repairs.ts';
import { withSteadyWrites } from './steady-files.ts';
import { createWordGuard } from './word-guard.ts';

const OLD = 'kb/Chats/Budget/2026-09-08.md';
const NEW = 'kb/Chats/Budget review/2026-09-08.md';
const MESSAGE: ChatMessage = { id: 'm1', author: 'Jane Doe', sent: '2026-09-08T09:00:00Z', text: 'One.', files: [], pictures: 0, webUrl: '', mine: false };
const CLOCK = createClockFake('2026-09-10T10:00:00Z');

// The day as a repair writes it again. The chat has another folder now than the note before.
const writeAgain = async (files: Files, repairs: Repairs): Promise<DayDone> => {
  const drive = createDriveReaderFake();
  const shared = { files, clock: CLOCK, logger: createLoggerFake(), progress: createProgressFake() };
  return writeDay(
    { ...shared, reader: createChatReaderFake(), drive, convertFile: createConvertFile({ reader: drive, ...shared }), kbRoot: 'kb', timezone: 'UTC', repairs },
    { chatId: 'c1', name: 'Budget review', kind: 'group', members: [], root: 'kb/Chats/Budget review', maxBytes: 1024 },
    { day: '2026-09-08', messages: [MESSAGE] },
    { file: OLD, hash: dayHash([MESSAGE]), messages: 1, ids: dayIds([MESSAGE]) }
  );
};

const named = (): Repairs => {
  const repairs = createRepairs();
  repairs.name([OLD]);
  return repairs;
};

type Wired = { readonly texts: NoteTexts; readonly files: Files; readonly repairs: Repairs };

// The disk with the record of the texts, as the program wires it.
const wired = (disk: Files): Wired => {
  const repairs = named();
  const texts = createNoteTexts({ files: disk, kbRoot: 'kb', logger: createLoggerFake(), now: () => 0 });
  const words = createWordGuard({ texts, copyOf: createOldCopies({ files: disk, clock: CLOCK, kbRoot: 'kb', repairs }), kbRoot: 'kb' });
  return { texts, repairs, files: withSteadyWrites(disk, { clock: CLOCK, kbRoot: 'kb', repairs, words }) };
};

describe('a day of a chat that a repair writes to another place than the note before', () => {
  it('is not recorded as a text of the tool alone when somebody had written in that note', async () => {
    const disk = createFilesFake({ texts: { [OLD]: '# Budget review\n\nMy own words.\n' } });
    const { texts, files, repairs } = wired(disk);

    expect((await writeAgain(files, repairs)).record?.file).toBe(NEW);
    expect(disk.written.get(NEW)).toContain('My own words.');
    expect(await texts.whose(NEW, disk.written.get(NEW) ?? '')).toBe('unknown');
  });

  it('is recorded as one when nothing but the tool wrote that note', async () => {
    const disk = createFilesFake();
    const { texts, files, repairs } = wired(disk);
    await files.writeText(OLD, '# Budget review\n');
    await writeAgain(files, repairs);

    expect(await texts.whose(NEW, disk.written.get(NEW) ?? '')).toBe('own');
  });

  it('keeps the words also on a disk with no record of the texts', async () => {
    const disk = createFilesFake({ texts: { [OLD]: '# Budget review\n\nMy own words.\n' } });

    expect((await writeAgain(disk, named())).failed).toStrictEqual([]);
    expect(disk.written.get(NEW)).toContain('My own words.');
  });
});
