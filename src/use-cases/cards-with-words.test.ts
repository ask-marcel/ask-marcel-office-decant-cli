import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { message } from '../test-helpers/thread-harness.ts';
import { createConvertFile } from './convert-file.ts';
import { createNoteTexts } from './note-texts.ts';
import type { NoteTexts } from './note-texts.ts';
import { createOldCopies } from './old-copies.ts';
import type { Files } from './ports/files.ts';
import { createRepairs } from './repairs.ts';
import { withSteadyWrites } from './steady-files.ts';
import { writeCards } from './thread-documents.ts';
import { writeLinkCards } from './thread-links.ts';
import type { LinkedTally } from './thread-links.ts';
import { createWordGuard } from './word-guard.ts';

const HERE = 'kb/Mailbox/threads/t1';
// The text of a file is not always at the place of its card.
const TEXT = `${HERE}/store/Plan.docx.md`;
const LINK = { url: 'https://contoso.sharepoint.com/Plan.docx', driveId: 'd1', itemId: 'i1', name: 'Plan.docx' };
const NO_LINKS: LinkedTally = { paths: [], linked: {}, referenced: [], skipped: [], failed: [], names: {}, unread: [], versions: {}, unlisted: [], refused: [] };

type Kind = { readonly name: string; readonly card: string; readonly write: (files: Files, text: string | undefined) => Promise<unknown> };

const KINDS: ReadonlyArray<Kind> = [
  {
    name: 'a file that a mail carried',
    card: `${HERE}/_attachments/Plan.docx.md`,
    write: async (files, text) => {
      const attachment = { id: 'a1', kind: 'file' as const, name: 'Plan.docx', contentType: '', contentId: '', size: 10, isInline: false };
      const file = { attachment, asName: 'Plan.docx', paths: text === undefined ? [] : [text], ...(text === undefined ? {} : { primary: text }) };
      return writeCards(
        { files, drive: createDriveReaderFake(), logger: createLoggerFake(), timezone: 'UTC' },
        { threadId: 't1', here: HERE, folder: `${HERE}/_attachments` },
        [{ message: message({ id: 'm1' }), body: '' }],
        { m1: [file] }
      );
    },
  },
  {
    name: 'a file that a mail links to',
    card: `${HERE}/_linked/Plan.docx.md`,
    write: async (files, text) => {
      const drive = createDriveReaderFake();
      const shared = { files, logger: createLoggerFake(), progress: createProgressFake() };
      const convertFile = createConvertFile({ ...shared, reader: drive, clock: createClockFake('2026-09-10T10:00:00Z') });
      const entry = { link: LINK, messageId: 'm1', received: '2026-09-08T09:00:00Z', asName: 'Plan.docx', paths: text === undefined ? [] : [text] };
      return writeLinkCards(
        { ...shared, reader: createMailReaderFake(), drive, convertFile, sourceName: 'Mailbox', timezone: 'UTC' },
        't1',
        HERE,
        { ...NO_LINKS, referenced: [entry] },
        undefined
      );
    },
  },
];

const wired = (disk: FilesFake): { readonly texts: NoteTexts; readonly files: Files } => {
  const [clock, repairs] = [createClockFake('2026-09-10T10:00:00Z'), createRepairs()];
  const texts = createNoteTexts({ files: disk, kbRoot: 'kb', logger: createLoggerFake(), now: () => 0 });
  const words = createWordGuard({ texts, copyOf: createOldCopies({ files: disk, clock, kbRoot: 'kb', repairs }), kbRoot: 'kb' });
  return { texts, files: withSteadyWrites(disk, { clock, kbRoot: 'kb', repairs, words }) };
};

describe.each(KINDS.map((kind) => [kind.name, kind] as const))('the card of %s', (_, { card, write }) => {
  it('is not recorded as a text of the tool alone when somebody had written in the text that it holds', async () => {
    const disk = createFilesFake({ texts: { [TEXT]: 'The plan.\n\nMy own words.\n' } });
    const { texts, files } = wired(disk);
    await write(files, TEXT);

    expect(disk.written.get(card)).toContain('My own words.');
    expect(await texts.whose(card, disk.written.get(card) ?? '')).toBe('unknown');
  });

  it('is recorded as one when the tool wrote that text', async () => {
    const disk = createFilesFake();
    const { texts, files } = wired(disk);
    await files.writeText(TEXT, 'The plan.\n');
    await write(files, TEXT);

    expect(await texts.whose(card, disk.written.get(card) ?? '')).toBe('own');
  });

  it('says from which note its text is, and says nothing when the file has no text', async () => {
    for (const text of [TEXT, undefined]) {
      const said: (readonly [string, ReadonlyArray<string>])[] = [];
      const disk = createFilesFake({ texts: { [TEXT]: 'The plan.\n' } });
      await write({ ...disk, carry: (to, from) => said.push([to, from]) }, text);

      expect(disk.written.has(card)).toBe(true);
      expect(said).toStrictEqual(text === undefined ? [] : [[card, [TEXT]]]);
    }
  });

  it('is written also on a disk that keeps no record of the texts', async () => {
    const disk = createFilesFake({ texts: { [TEXT]: 'The plan.\n' } });
    await write(withSteadyWrites(disk), TEXT);

    expect(disk.written.get(card)).toContain('The plan.');
  });
});
