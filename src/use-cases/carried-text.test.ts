import { describe, expect, it } from 'bun:test';
import { NO_TEXT_BESIDE_NOTE, UNOPENED_ZIP_NOTE } from '../domain/kb-document.ts';
import { EMPTY_FILE_NOTE } from '../domain/nothing-read.ts';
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
    { path: 'b.docx', text: '' },
  ],
  {
    totalEntries: 120,
  }
);
const TEXT = [
  '4 files.\n116 of its 120 files stay in the archive: the converter read the first 4.',
  '## Plan.docx\n\nThe plan https://example.com/agenda',
  '## old/a.zip\n\nnested archives are not unpacked here',
  `## empty.txt\n\n${EMPTY_FILE_NOTE}`,
  '## b.docx\n\n_No text could be read from this file. Open it in the zip beside this note._',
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

  describe('an invitation', () => {
    const SAYS = 'We meet at the lake house on Monday and leave again on Tuesday.';
    const INVITE = MAIL.replace('Papers.ZIP', 'Offsite.ics');
    const calendar = (...lines: ReadonlyArray<string>): string => ['BEGIN:VCALENDAR', ...lines, 'END:VCALENDAR'].join('\r\n');
    const EVENT = calendar('BEGIN:VEVENT', 'SUMMARY:Offsite', 'DTSTART:20270104T090000Z', `DESCRIPTION:${SAYS}`, 'END:VEVENT');

    it('has a note with its fields and its text, and no raw calendar', async () => {
      const note = await noteOf({ localMarkdown: async () => ok(EVENT) }, INVITE, 'Offsite.ics');

      expect(note).toContain('Offsite');
      expect(note).toContain(SAYS);
      expect(note).not.toContain('VEVENT');
    });

    it('does not say again what the saved mail says', async () => {
      const note = await noteOf({ localMarkdown: async () => ok(EVENT) }, INVITE.replace('See the zip.', SAYS), 'Offsite.ics');

      expect(note).toContain('has the same text');
      expect(note).not.toContain(SAYS);
    });

    it('with no meeting sends its reader to the file, and a file that is no calendar keeps its words', async () => {
      expect(await noteOf({ localMarkdown: async () => ok(calendar('VERSION:2.0')) }, INVITE, 'Offsite.ics')).toEndWith(`\n\n${NO_TEXT_BESIDE_NOTE}\n`);
      expect(await noteOf({ localMarkdown: async () => ok('no calendar') }, INVITE, 'Offsite.ics')).toEndWith('\n\nno calendar\n');
    });
  });

  it('a zip that was not read for another reason has a note with that reason', async () => {
    const localArchive: CarriedReader['localArchive'] = async () => err({ kind: 'permanent', message: 'the conversion took longer than 120 s and was stopped' });

    expect(await noteOf({ localArchive })).toContain('_This zip could not be read: the conversion took longer than 120 s and was stopped. Open the file beside this note._');
  });

  it('a file with nothing in it has a note that says so, and one that nothing reads has none', async () => {
    const other = MAIL.replace('Papers.ZIP', 'Seats.csv');

    expect(await noteOf({}, other, 'Seats.csv')).toEndWith(`\n\n${EMPTY_FILE_NOTE}\n`);
    expect(await noteOf({}, MAIL.replace('Papers.ZIP', 'Chart.docx'), 'Chart.docx')).toEndWith(`\n\n${NO_TEXT_BESIDE_NOTE}\n`);
    expect(await noteOf({ localMarkdown: async () => err({ kind: 'permanent', message: 'no' }) }, other, 'Seats.csv')).toBeUndefined();
  });
});

describe.each([
  ['in a library', inLibrary, 'kb/Fwd/Fwd.eml'],
  ['on a mail', onAMail, 'kb/Fwd'],
] as const)('the note of a saved mail, %s', (_where, convert, folder) => {
  const partOf = (name: string, body: string, encoding = '7bit'): string =>
    `--B\r\nContent-Type: application/x; name="${name}"\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n${body}\r\n`;
  const HEAD = 'Subject: Fwd\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n';

  it('names each file that it carried, and says of which there is no text and why', async () => {
    const words = '--B\r\n\r\nHello.\r\n';
    const mail = `${HEAD}${words}${['Plan.docx', 'Offer.pdf', 'Old.ppt'].map((name) => partOf(name, 'x')).join('')}${partOf('Empty.txt', '')}${partOf('Cut.pdf', '%%%', 'base64')}--B--`;
    const localMarkdown: CarriedReader['localMarkdown'] = async (path) => {
      if (path.endsWith('.docx')) return ok('The plan.');
      return path.endsWith('.pdf') ? err({ kind: 'protected', message: 'password' }) : err({ kind: 'permanent', message: 'no path' });
    };
    const files = await convert({ ...READS, localMarkdown }, mail);

    expect(files.written.get(`${folder}/Fwd.eml.md`)).toEndWith(
      [
        '**Subject:** Fwd\n\nHello.\n\n**Carried by this message:**',
        '- [Plan.docx](Plan.docx.md)',
        '- [Offer.pdf](Offer.pdf): a password closes it',
        '- [Old.ppt](Old.ppt): no text could be read from it',
        '- Empty.txt: it is an empty file',
        '- Cut.pdf: it did not come whole in the mail, so it is not here\n',
      ].join('\n')
    );
  });

  it('shows a picture that it carried', async () => {
    const mail = `${HEAD}--B\r\n\r\nSee [cid:a.png]\r\n--B\r\nContent-Type: image/png; name="a.png"\r\n\r\nx\r\n--B--`;
    const files = await convert({ ...READS, localMarkdown: async () => err({ kind: 'permanent', message: 'png is an image' }) }, mail);

    expect(files.written.get(`${folder}/Fwd.eml.md`)).toEndWith('See ![a.png](a.png)\n');
  });
});
