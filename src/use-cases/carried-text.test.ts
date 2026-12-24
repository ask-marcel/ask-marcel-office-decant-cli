import { describe, expect, it } from 'bun:test';
import { NO_TEXT_NOTE, UNOPENED_ZIP_NOTE } from '../domain/kb-document.ts';
import { err, ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { CarriedReader } from './carried-text.ts';
import { createConvertAttachment } from './convert-attachment.ts';
import { createConvertFile } from './convert-file.ts';

const MAIL = [
  'Subject: Fwd',
  'Content-Type: multipart/mixed; boundary="B"',
  '',
  '--B',
  '',
  'See the zip.',
  '--B',
  'Content-Type: application/zip; name="Papers.ZIP"',
  '',
  'zip',
  '--B--',
].join('\r\n');
const LINK = 'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fagenda&data=05';
const ENTRIES = Object.assign(
  [
    { path: 'Plan.docx', text: `The plan ${LINK}\n` },
    { path: 'old/a.zip', note: 'nested archives are not unpacked here' },
    { path: 'empty.txt', text: '' },
  ],
  {
    totalEntries: 120,
  }
);
const TEXT = [
  '3 files.\n117 of its 120 files stay in the archive: the converter read the first 3.',
  '## Plan.docx\n\nThe plan https://example.com/agenda',
  '## old/a.zip\n\nnested archives are not unpacked here',
  `## empty.txt\n\n${NO_TEXT_NOTE}`,
].join('\n\n');

const READS: CarriedReader = { localMarkdown: async () => ok(''), localArchive: async () => ok(ENTRIES) };

const inLibrary = async (reads: CarriedReader, mail: string): Promise<FilesFake> => {
  const files = createFilesFake();
  const reader = { ...createDriveReaderFake({ bytes: { i1: new TextEncoder().encode(mail) } }), ...reads } as ReturnType<typeof createDriveReaderFake>;
  const convert = createConvertFile({ reader, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake() });
  const item = { id: 'i1', name: 'Fwd.eml', kind: 'file' as const, size: 10, path: 'Fwd.eml', lastModified: '', cTag: 'c1', webUrl: 'https://example.com/o' };
  await convert({ item, driveId: 'd1', site: 'Leads', library: 'Documents', maxBytes: 1000, libraryRoot: 'kb/Fwd' });
  return files;
};

const onAMail = async (reads: CarriedReader, mail: string): Promise<FilesFake> => {
  const files = createFilesFake();
  const reader = createMailReaderFake({ attachmentRaw: { a1: mail } });
  const convert = createConvertAttachment({ reader, files, logger: createLoggerFake(), unpackArchive: reads.localArchive, convertLocal: reads.localMarkdown });
  const stamp = { source: 'x', site: 'Mailbox', library: 'Inbox', path: 'Fwd', lastModified: '', syncedAt: '' };
  const attachment = { id: 'a1', name: 'Fwd.eml', contentType: 'message/rfc822', size: 10, isInline: false, contentId: '', kind: 'file' as const };
  await convert({ messageId: 'm1', attachment, folder: 'kb', stamp, maxBytes: 1000 });
  return files;
};

describe.each([
  ['in a library', inLibrary, 'kb/Fwd/Fwd.eml'],
  ['on a mail', onAMail, 'kb/Fwd'],
] as const)('a file that a saved mail carried, %s', (_where, convert, folder) => {
  const noteOf = async (reads: Partial<CarriedReader>, mail = MAIL, name = 'Papers.ZIP'): Promise<string | undefined> =>
    (await convert({ ...READS, ...reads }, mail)).written.get(`${folder}/${name}.md`);

  it('a zip has a note with the text of each file in it, and with what is left out', async () => {
    expect(await noteOf({})).toEndWith(`original: ./Papers.ZIP\n---\n\n${TEXT}\n`);
  });

  it('a zip that does not open has a note that says so', async () => {
    expect(await noteOf({ localArchive: async () => err({ kind: 'permanent', message: 'not a valid zip archive' }) })).toEndWith(`\n\n${UNOPENED_ZIP_NOTE}\n`);
  });

  it('a file with nothing in it has a note that says so, and one that nothing reads has none', async () => {
    const other = MAIL.replace('Papers.ZIP', 'Seats.csv');

    expect(await noteOf({}, other, 'Seats.csv')).toEndWith(`\n\n${NO_TEXT_NOTE}\n`);
    expect(await noteOf({ localMarkdown: async () => err({ kind: 'permanent', message: 'no' }) }, other, 'Seats.csv')).toBeUndefined();
  });
});
