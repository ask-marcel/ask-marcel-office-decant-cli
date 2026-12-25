import { describe, expect, it } from 'bun:test';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { NO_TEXT_NOTE, SCANNED_PDF_NOTE } from '../domain/kb-document.ts';
import type { DocumentStamp } from '../domain/kb-document.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createConvertAttachment } from './convert-attachment.ts';
import type { AttachmentOutcome } from './convert-attachment.ts';
import type { MailAttachment } from './ports/mail-reader.ts';

const FOLDER = 'kb/Mailbox/threads/2026/2026-05-12 Contrat a3f9c1_attachments';

const stamp: DocumentStamp = {
  source: 'https://outlook.office.com/mail/id/m1',
  site: 'Mailbox',
  library: 'Inbox',
  path: 'Contrat Contoso',
  lastModified: '2026-05-12T09:31:00Z',
  syncedAt: '2026-07-23T14:00:00Z',
};

const attachment = (over: Partial<MailAttachment> = {}): MailAttachment => ({
  id: 'att1',
  name: 'Contrat.docx',
  contentType: 'application/vnd.openxmlformats',
  size: 4096,
  isInline: false,
  contentId: '',
  ...over,
  kind: over.kind ?? 'file',
});

const ICS = [
  'BEGIN:VCALENDAR',
  'METHOD:REQUEST',
  'BEGIN:VEVENT',
  'SUMMARY:smartRoute x Fabrikam',
  'DTSTART:20260812T060000Z',
  'LOCATION:Teams',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const EML = [
  'From: Mei Lin <mei@example.com>',
  'Subject: Fwd: Contrat',
  'Content-Type: multipart/mixed; boundary="B"',
  '',
  '--B',
  'Content-Type: text/plain',
  '',
  'Voici le contrat.',
  '--B',
  'Content-Type: application/vnd; name="Contrat.docx"',
  'Content-Transfer-Encoding: base64',
  'Content-Disposition: attachment; filename="Contrat.docx"',
  '',
  'QUJD',
  '--B--',
].join('\r\n');

const run = async (
  over: Partial<MailAttachment> = {},
  seeds: { reader?: MailReaderSeed; files?: FilesFakeSeed; drive?: DriveReaderSeed; maxBytes?: number; rendered?: string; pathBudget?: number } = {}
): Promise<{ outcome: AttachmentOutcome; files: FilesFake; logger: LoggerFake }> => {
  const files = createFilesFake(seeds.files);
  const logger = createLoggerFake();
  const drive = createDriveReaderFake(seeds.drive);
  const convert = createConvertAttachment({
    reader: createMailReaderFake(seeds.reader),
    files,
    logger,
    unpackArchive: drive.localArchive,
    convertLocal: drive.localMarkdown,
    pathBudget: seeds.pathBudget,
  });
  const outcome = await convert({
    messageId: 'm1',
    attachment: attachment(over),
    folder: FOLDER,
    stamp,
    maxBytes: seeds.maxBytes ?? 50 * 1024 * 1024,
    rendered: seeds.rendered,
  });
  return { outcome, files, logger };
};

describe('keeping what was attached to a mail', () => {
  it('a Word attachment lands as markdown beside the conversation', async () => {
    const { outcome, files } = await run();

    expect(outcome).toEqual({ kind: 'converted', outputs: [`${FOLDER}/Contrat.docx`, `${FOLDER}/Contrat.docx.md`], primary: `${FOLDER}/Contrat.docx.md`, media: [] });
    expect(files.written.get(`${FOLDER}/Contrat.docx.md`)).toContain('converted att1');
  });

  it('the attachment carries the same provenance as the conversation it came with', async () => {
    const { files } = await run();

    expect(files.written.get(`${FOLDER}/Contrat.docx.md`)).toContain('source: https://outlook.office.com/mail/id/m1');
  });

  it('an attachment that converted to nothing still lands, with a note in its place', async () => {
    const { files } = await run({ name: 'Vide.docx' }, { reader: { attachmentTexts: { att1: '   ' } } });

    expect(files.written.get(`${FOLDER}/Vide.docx.md`)).toContain('No text could be read');
  });

  it('a deck attachment lands as markdown and a PDF, pointing at each other', async () => {
    const { outcome, files } = await run({ name: 'Roadmap.pptx' });

    expect(outcome).toEqual({ kind: 'converted', outputs: [`${FOLDER}/Roadmap.pptx.pdf`, `${FOLDER}/Roadmap.pptx.md`], primary: `${FOLDER}/Roadmap.pptx.md`, media: [] });
    expect(files.written.get(`${FOLDER}/Roadmap.pptx.md`)).toContain('pdf: ./Roadmap.pptx.pdf');
    expect(files.binary.has(`${FOLDER}/Roadmap.pptx.pdf`)).toBe(true);
  });

  it('a PDF attachment is kept as it came, with its text beside it', async () => {
    const { outcome, files } = await run({ name: 'Contrat.pdf' });

    expect(outcome).toEqual({ kind: 'converted', outputs: [`${FOLDER}/Contrat.pdf`, `${FOLDER}/Contrat.pdf.md`], primary: `${FOLDER}/Contrat.pdf.md`, media: [] });
    expect(files.written.get(`${FOLDER}/Contrat.pdf.md`)).toContain('pdf: ./Contrat.pdf');
  });

  // Pinned whole: with no pages to link, the note is all the body holds.
  it('a scanned PDF attachment with no pages says so, and the note is all its body holds', async () => {
    const { outcome, files } = await run({ name: 'Scan.pdf' }, { reader: { attachmentTexts: { att1: '' } } });
    const written = files.written.get(`${FOLDER}/Scan.pdf.md`) ?? '';

    expect(outcome.kind).toBe('converted');
    expect(written).toEndWith(`---\n\n${SCANNED_PDF_NOTE}\n`);
    expect(written).not.toContain('ocr:');
  });

  // A scan is kept the way a library keeps one: each page taken out as a picture and linked, below the
  // note that says the file had no text layer.
  it('a scanned PDF attachment has its pages taken out and linked one by one, below the note', async () => {
    const pages = {
      att1: [
        { path: 'pdf_page1_Im0.png', bytes: new Uint8Array([1]) },
        { path: 'pdf_page2_Im0.png', bytes: new Uint8Array([2]) },
      ],
    };
    const media = [`${FOLDER}/Scan.pdf.media/image-01.png`, `${FOLDER}/Scan.pdf.media/image-02.png`];
    const { outcome, files } = await run({ name: 'Scan.pdf' }, { reader: { attachmentTexts: { att1: '' }, attachmentImages: pages } });
    const written = files.written.get(`${FOLDER}/Scan.pdf.md`) ?? '';

    expect(written).toContain('carries no text layer');
    expect(written).toEndWith('\n\n## Images\n\n![image-01.png](./Scan.pdf.media/image-01.png)\n\n![image-02.png](./Scan.pdf.media/image-02.png)\n');
    expect(outcome.kind === 'converted' && outcome.media).toStrictEqual(media);
    expect(outcome.kind === 'converted' && outcome.outputs).toStrictEqual([`${FOLDER}/Scan.pdf`, `${FOLDER}/Scan.pdf.md`, ...media]);
  });

  it('a scanned PDF attachment whose page will not write fails, naming the write', async () => {
    const pages = { att1: [{ path: 'pdf_page1_Im0.png', bytes: new Uint8Array([1]) }] };
    const { outcome } = await run({ name: 'Scan.pdf' }, { reader: { attachmentTexts: { att1: '' }, attachmentImages: pages }, files: { failByteWritesMatching: '.media/' } });

    expect(outcome).toMatchObject({ kind: 'failed' });
    expect(outcome.kind === 'failed' ? outcome.reason : '').toStartWith('write-failed: ');
  });

  it('a scanned PDF attachment whose pages cannot be taken out says why in the log, and keeps the note alone', async () => {
    const { files, logger } = await run(
      { name: 'Scan.pdf' },
      { reader: { attachmentTexts: { att1: '' }, failCalls: { attachmentImages: { kind: 'transient', message: 'timed out' } } } }
    );

    expect(files.written.get(`${FOLDER}/Scan.pdf.md`) ?? '').toEndWith(`---\n\n${SCANNED_PDF_NOTE}\n`);
    expect(logger.calls).toContainEqual({ level: 'warn', event: 'images.failed', meta: { attachmentId: 'att1', filename: 'Scan.pdf', cause: 'transient' } });
  });

  it('a PDF attachment that has a text layer keeps that text rather than a note', async () => {
    const { files } = await run({ name: 'Contrat.pdf' }, { reader: { attachmentTexts: { att1: 'The signed contract.' } } });
    const written = files.written.get(`${FOLDER}/Contrat.pdf.md`) ?? '';

    expect(written).toContain('The signed contract.');
    expect(written).not.toContain('carries no text layer');
  });

  it('a PDF attachment whose text layer is only whitespace is treated as scanned', async () => {
    const { files } = await run({ name: 'Scan.pdf' }, { reader: { attachmentTexts: { att1: '   ' } } });

    expect(files.written.get(`${FOLDER}/Scan.pdf.md`) ?? '').toContain('carries no text layer');
  });

  it('a photo attachment is kept, with a companion that names it and says that ask-marcel-office-sync does not read the text of a picture', async () => {
    const { outcome, files } = await run({ name: 'Tableau.jpg', size: 64 * 1024 });
    const written = files.written.get(`${FOLDER}/Tableau.jpg.md`) ?? '';

    expect(outcome.kind).toBe('converted');
    expect(files.binary.has(`${FOLDER}/Tableau.jpg`)).toBe(true);
    expect(written).toContain('image: ./Tableau.jpg');
    expect(written).toContain('ask-marcel-office-sync does not read the text of a picture');
    expect(written).not.toContain('No text could be read');
    expect(written).not.toContain('ocr:');
  });

  it('a drawing attachment is kept with a note pointing at the file', async () => {
    const { files } = await run({ name: 'Logo.svg' });

    expect(files.written.get(`${FOLDER}/Logo.svg.md`)).toContain('Open the file beside this note');
  });

  it('an archive attachment becomes a folder holding one markdown file per document inside it', async () => {
    const entries = [
      { path: 'notes.docx', text: '# Notes' },
      { path: 'sous-dossier/deck.pptx', text: '## Slide 1' },
    ];
    const { outcome, files } = await run({ name: 'Livraison.zip' }, { drive: { archiveEntries: entries } });

    expect(outcome.kind).toBe('converted');
    expect(files.binary.has(`${FOLDER}/Livraison/Livraison.zip`)).toBe(true);
    expect(files.written.get(`${FOLDER}/Livraison/notes.docx.md`)).toContain('# Notes');
    expect(files.written.get(`${FOLDER}/Livraison/sous-dossier/deck.pptx.md`)).toContain('## Slide 1');
  });

  // The same archive attached to a mail unpacks as it does in a library.
  it('an archive attachment of one folder keeps that folder, and its pages link to each other', async () => {
    const entries = [
      { path: 'Livraison/index.html', text: 'See [Week 2](pages/week2.html).' },
      { path: 'Livraison/pages/week2.html', text: 'Back to [the summary](../index.html).' },
    ];
    const { files } = await run({ name: 'Livraison.zip' }, { drive: { archiveEntries: entries } });

    expect(files.written.get(`${FOLDER}/Livraison/Livraison/index.html.md`)).toContain('See [Week 2](pages/week2.html.md).');
    expect(files.written.get(`${FOLDER}/Livraison/Livraison/pages/week2.html.md`)).toContain('Back to [the summary](../index.html.md).');
  });

  it('a document unpacked from an archive records where it sat inside it', async () => {
    const { files } = await run({ name: 'Livraison.zip' }, { drive: { archiveEntries: [{ path: 'notes.docx', text: '# Notes' }] } });

    expect(files.written.get(`${FOLDER}/Livraison/notes.docx.md`)).toContain('zip_entry: notes.docx');
  });

  it('a link Outlook wrapped in a document of an archive reads as where it goes', async () => {
    const wrapped = 'https://nam02.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fagenda&data=05%7C02%7Cx&reserved=0';
    const { files } = await run({ name: 'Livraison.zip' }, { drive: { archiveEntries: [{ path: 'notes.html', text: `See ${wrapped}` }] } });

    expect(files.written.get(`${FOLDER}/Livraison/notes.html.md`)).toContain('See https://example.com/agenda');
  });

  it('a document inside an archive that could not be converted keeps the reason in its place', async () => {
    const { files } = await run({ name: 'Livraison.zip' }, { drive: { archiveEntries: [{ path: 'video.mp4', note: 'unsupported entry' }] } });

    expect(files.written.get(`${FOLDER}/Livraison/video.mp4.md`)).toContain('unsupported entry');
  });

  it('an archive that cannot be unpacked is reported after its bytes were kept', async () => {
    const { outcome, files } = await run({ name: 'Livraison.zip' }, { drive: { failWith: { kind: 'permanent', message: 'not a zip' } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'permanent: not a zip' });
    expect(files.binary.has(`${FOLDER}/Livraison/Livraison.zip`)).toBe(true);
  });

  it('a signature image inlined in the mail is handled like any other picture', async () => {
    const { outcome } = await run({ name: 'logo-signature.png', isInline: true });

    expect(outcome.kind).toBe('converted');
  });

  it('the pictures a Word attachment holds are taken out of it, since it keeps no copy you can look at', async () => {
    const images = { att1: [{ path: 'word/media/image1.png', bytes: new Uint8Array([1, 2, 3]) }] };
    const { outcome, files } = await run({}, { reader: { attachmentImages: images } });
    const written = files.written.get(`${FOLDER}/Contrat.docx.md`) ?? '';

    expect(files.binary.has(`${FOLDER}/Contrat.docx.media/image-01.png`)).toBe(true);
    expect(written).toEndWith('\n\n## Images\n\n![image-01.png](./Contrat.docx.media/image-01.png)\n');
    expect(outcome.kind === 'converted' && outcome.media).toEqual([`${FOLDER}/Contrat.docx.media/image-01.png`]);
  });

  it('a kind that keeps a copy you can look at is not asked for its pictures', async () => {
    const { outcome } = await run({ name: 'Contrat.pdf' }, { reader: { attachmentImages: { att1: [{ path: 'p.png', bytes: new Uint8Array([1]) }] } } });

    expect(outcome.kind === 'converted' && outcome.media).toStrictEqual([]);
  });

  it('a picture read that fails costs the pictures and not the text', async () => {
    const { outcome, files } = await run({}, { reader: { failCalls: { attachmentImages: { kind: 'transient', message: 'timed out' } } } });

    expect(outcome.kind).toBe('converted');
    expect(files.written.get(`${FOLDER}/Contrat.docx.md`)).toContain('converted att1');
  });

  it('a picture read that fails is logged by the attachment id, its file name under the key the logger redacts', async () => {
    const { logger } = await run({}, { reader: { failCalls: { attachmentImages: { kind: 'transient', message: 'timed out' } } } });

    expect(logger.calls).toContainEqual({ level: 'warn', event: 'images.failed', meta: { attachmentId: 'att1', filename: 'Contrat.docx', cause: 'transient' } });
  });

  // Read as text first, a saved email lost every letter outside ASCII that it carried 8-bit, the
  // bytes of UTF-8 read again as single characters.
  it('a saved email whose text travelled 8-bit in UTF-8 keeps every letter it carried', async () => {
    const accented = EML.replace('Content-Type: text/plain', 'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit').replace(
      'Voici le contrat.',
      'Voici le contrat signé, 合同.'
    );
    const { files } = await run({ name: 'Fwd.eml' }, { reader: { attachmentRaw: { att1: accented } } });

    expect(files.written.get(`${FOLDER}/Fwd/Fwd.eml.md`)).toContain('Voici le contrat signé, 合同.');
  });

  it('a saved email is unpacked: the message it held, and the file it carried as a file', async () => {
    const { outcome, files } = await run({ name: 'Fwd.eml' }, { reader: { attachmentRaw: { att1: EML } } });
    const written = files.written.get(`${FOLDER}/Fwd/Fwd.eml.md`) ?? '';

    expect(written).toContain('**Subject:** Fwd: Contrat');
    expect(written).toContain('Voici le contrat.');
    expect(written).not.toContain('QUJD');
    expect(files.binary.get(`${FOLDER}/Fwd/Contrat.docx`)).toEqual(new Uint8Array([65, 66, 67]));
    expect(files.written.get(`${FOLDER}/Fwd/Contrat.docx.md`)).toContain(`converted ${FOLDER}/Fwd/Contrat.docx`);
    expect(files.written.get(`${FOLDER}/Fwd/Contrat.docx.md`)).toContain('original: ./Contrat.docx');
    expect(outcome).toEqual({
      kind: 'converted',
      outputs: [`${FOLDER}/Fwd/Fwd.eml.md`, `${FOLDER}/Fwd/Contrat.docx`, `${FOLDER}/Fwd/Contrat.docx.md`],
      primary: `${FOLDER}/Fwd/Fwd.eml.md`,
      media: [],
    });
  });

  // A saved email and an archive unpack into a folder named for the file, and its note or the archive
  // itself sits inside under the name again, so the name stands in the path twice.
  it('a saved email attached to a mail is cut until the folder named for it and the note inside it both fit', async () => {
    const { outcome } = await run({ name: `${'a'.repeat(100)}.eml` }, { reader: { attachmentRaw: { att1: EML } }, pathBudget: 259 });
    const note = outcome.kind === 'converted' ? (outcome.primary ?? '') : '';

    expect(note.slice(FOLDER.length)).toMatch(/^\/(a{57}-[0-9a-f]{8})\/\1\.eml\.md$/);
    expect(note.length + '.~000000'.length).toBeLessThanOrEqual(259);
  });

  it('an archive attached to a mail is cut until the folder named for it and the archive inside it both fit', async () => {
    const { outcome } = await run({ name: `${'a'.repeat(100)}.zip` }, { drive: { archiveEntries: [{ path: 'notes.docx', text: '# Notes' }] }, pathBudget: 259 });

    expect(outcome.kind === 'converted' && outcome.outputs[0]?.slice(FOLDER.length)).toMatch(/^\/(a{57}-[0-9a-f]{8})\/\1\.zip$/);
  });

  it('a file a saved email attachment carried is cut to fit its folder, and its text lands beside it under the same name', async () => {
    const long = EML.replaceAll('Contrat.docx', `${'p'.repeat(150)}.docx`);
    const { outcome } = await run({ name: 'Fwd.eml' }, { reader: { attachmentRaw: { att1: long } }, pathBudget: 259 });

    expect(outcome.kind === 'converted' && outcome.outputs.slice(1).map((path) => path.slice(FOLDER.length))).toEqual([
      expect.stringMatching(/^\/Fwd\/p{124}-[0-9a-f]{8}\.docx$/),
      expect.stringMatching(/^\/Fwd\/p{124}-[0-9a-f]{8}\.docx\.md$/),
    ]);
  });

  // The wiring, not the builder. The document standing for a saved email named none of its parts:
  // a spreadsheet the mail was written to send sat converted beside it and was mentioned nowhere.
  it('the document standing for a saved email names what the email carried, and links it', async () => {
    const { files } = await run({ name: 'Fwd.eml' }, { reader: { attachmentRaw: { att1: EML } } });
    const written = files.written.get(`${FOLDER}/Fwd/Fwd.eml.md`) ?? '';

    expect(written).toContain('**Carried by this message:**');
    expect(written).toContain('- [Contrat.docx](Contrat.docx.md)');
  });

  // The reading is what a reader wants; when the converter could not make one, the file is all
  // there is and the link has to reach that instead.
  it('a part nothing could read is linked as the file itself, there being no reading to open', async () => {
    const { files } = await run({ name: 'Fwd.eml' }, { reader: { attachmentRaw: { att1: EML } }, drive: { failWith: { kind: 'permanent', message: 'not convertible' } } });

    expect(files.written.get(`${FOLDER}/Fwd/Fwd.eml.md`) ?? '').toContain('- [Contrat.docx](Contrat.docx)');
  });

  // Where the sender put it. The signature of a forwarded mail reads `[cid:Logo5_….png]` with the
  // picture on disk beside it under exactly that name, and nothing joined the two up.
  // `QUJD` decodes to three bytes, so it is repeated until the part clears the ten-kilobyte line
  // below which a picture is treated as chrome and never read.
  const BIG = 'QUJD'.repeat(4000);

  const asPicture = (): string =>
    EML.replace('Voici le contrat.', 'Regards\r\n\r\n[cid:Logo.png]')
      .replace('Content-Type: application/vnd; name="Contrat.docx"', 'Content-Type: image/png; name="Logo.png"')
      .replace('filename="Contrat.docx"', 'filename="Logo.png"')
      .replace('\r\nQUJD\r\n', `\r\n${BIG}\r\n`);

  const REFUSED = { failWith: { kind: 'permanent' as const, message: 'png is an image' } };

  // The library refuses an image outright, and the picture is kept and shown where the mail pointed.
  it('a picture inside a saved email is shown alone, with nothing quoted under it', async () => {
    const { files } = await run({ name: 'Fwd.eml' }, { reader: { attachmentRaw: { att1: asPicture() } }, drive: REFUSED });
    const written = files.written.get(`${FOLDER}/Fwd/Fwd.eml.md`) ?? '';

    expect(written).toContain('![Logo.png](Logo.png)');
    expect(written).not.toContain('\n> ');
  });

  it('a part whose bytes cannot be written ends the conversion rather than half unpacking it', async () => {
    const { outcome } = await run(
      { name: 'Fwd.eml' },
      { reader: { attachmentRaw: { att1: EML } }, files: { failWriteWith: { kind: 'write-failed', path: 'kb', message: 'disk full' } } }
    );

    expect(outcome.kind).toBe('failed');
  });

  it('a picture the saved email pointed at by cid is shown where it pointed', async () => {
    const withLogo = EML.replace('Voici le contrat.', 'Regards\r\n\r\n[cid:Logo.png]')
      .replace('Content-Type: application/vnd; name="Contrat.docx"', 'Content-Type: image/png; name="Logo.png"')
      .replace('filename="Contrat.docx"', 'filename="Logo.png"');
    const { files } = await run({ name: 'Fwd.eml' }, { reader: { attachmentRaw: { att1: withLogo } } });
    const written = files.written.get(`${FOLDER}/Fwd/Fwd.eml.md`) ?? '';

    expect(written).toContain('![Logo.png](Logo.png)');
    expect(written).not.toContain('[cid:Logo.png]');
    expect(written).not.toContain('- [Logo.png]');
  });

  // The card standing for a saved email takes its body from this document, so a wrapper left here
  // is a wrapper in the thread's folder too.
  it('a link Outlook wrapped inside a saved email is unwrapped like any other', async () => {
    const wrapped = 'https://apc01.safelinks.protection.outlook.com/?url=https%3A%2F%2Faka.ms%2FAAb9ysg&reserved=0';
    const withLink = EML.replace('Voici le contrat.', `See ${wrapped}`);
    const { files } = await run({ name: 'Fwd.eml' }, { reader: { attachmentRaw: { att1: withLink } } });

    expect(files.written.get(`${FOLDER}/Fwd/Fwd.eml.md`) ?? '').toContain('See https://aka.ms/AAb9ysg');
  });

  it('a file inside a saved email that nothing can read keeps the file and loses only the text', async () => {
    const { outcome, files } = await run({ name: 'Fwd.eml' }, { reader: { attachmentRaw: { att1: EML } }, drive: { failWith: { kind: 'permanent', message: 'not convertible' } } });

    expect(files.binary.has(`${FOLDER}/Fwd/Contrat.docx`)).toBe(true);
    expect(files.written.has(`${FOLDER}/Fwd/Contrat.docx.md`)).toBe(false);
    expect(outcome.kind).toBe('converted');
  });

  it('a saved email Graph refused to hand over is reported, not written half-done', async () => {
    const { outcome } = await run({ name: 'Fwd.eml' }, { reader: { failCalls: { attachmentBytes: { kind: 'transient', message: 'timed out' } } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'transient: timed out' });
  });

  it('a saved email holding no message of its own still lands, saying so', async () => {
    const { files } = await run({ name: 'Fwd.eml' }, { reader: { attachmentRaw: { att1: '' } } });

    expect(files.written.get(`${FOLDER}/Fwd/Fwd.eml.md`)).toContain(NO_TEXT_NOTE);
  });

  it('a saved email whose message cannot be written is reported rather than leaving its files alone on disk', async () => {
    const { outcome } = await run({ name: 'Fwd.eml' }, { reader: { attachmentRaw: { att1: EML } }, files: { failWritesMatching: 'Fwd.eml.md' } });

    expect(outcome.kind).toBe('failed');
  });

  it('a file inside a saved email that cannot be written is reported rather than passed over', async () => {
    const { outcome } = await run({ name: 'Fwd.eml' }, { reader: { attachmentRaw: { att1: EML } }, files: { failWritesMatching: 'Contrat.docx' } });

    expect(outcome.kind).toBe('failed');
  });

  it('a workbook the source read as empty says so rather than sitting beside a silent file', async () => {
    const { files } = await run({ name: 'Budget.xlsx' }, { reader: { attachmentTexts: { att1: '   ' } } });

    expect(files.written.get(`${FOLDER}/Budget.xlsx.md`)).toContain(NO_TEXT_NOTE);
  });

  it('a workbook Graph refused to hand over is reported after its text was read', async () => {
    const { outcome } = await run({ name: 'Budget.xlsx' }, { reader: { failCalls: { attachmentBytes: { kind: 'transient', message: 'timed out' } } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'transient: timed out' });
  });

  it('a workbook is kept as it came, beside the text read out of it', async () => {
    const { outcome, files } = await run({ name: 'Budget.xlsx' });
    const written = files.written.get(`${FOLDER}/Budget.xlsx.md`) ?? '';

    expect(outcome).toEqual({
      kind: 'converted',
      outputs: [`${FOLDER}/Budget.xlsx`, `${FOLDER}/Budget.xlsx.md`],
      primary: `${FOLDER}/Budget.xlsx.md`,
      media: [],
    });
    expect(files.binary.has(`${FOLDER}/Budget.xlsx`)).toBe(true);
    expect(written).toContain('original: ./Budget.xlsx');
    expect(written).toContain('converted att1');
  });

  it('a workbook the source refused to read is reported rather than kept with an empty note beside it', async () => {
    const { outcome } = await run({ name: 'Budget.xlsx' }, { reader: { failCalls: { attachmentMarkdown: { kind: 'transient', message: 'timed out' } } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'transient: timed out' });
  });

  it('a workbook whose conversion was stopped at the time limit fails alone with that reason, and nothing is written for it', async () => {
    const stopped = { kind: 'permanent', message: 'the conversion took longer than 120 s and was stopped' } as const;
    const { outcome, files } = await run({ name: 'Raw Data.xlsx' }, { reader: { failCalls: { attachmentMarkdown: stopped } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'permanent: the conversion took longer than 120 s and was stopped' });
    expect([...files.written.keys()]).toHaveLength(0);
  });

  it('a meeting invitation is read down to the meeting, not kept as the file it came in', async () => {
    const { outcome, files } = await run({ name: 'invite.ics', contentType: 'text/calendar' }, { reader: { attachmentTexts: { att1: ICS } } });
    const written = files.written.get(`${FOLDER}/invite.ics.md`) ?? '';

    expect(outcome.kind).toBe('converted');
    expect(written).toContain('## smartRoute x Fabrikam');
    expect(written).toContain('**When:** 2026-08-12 06:00 (UTC)');
    expect(written).toContain('**Where:** Teams');
  });

  it('an invitation holding no meeting says so rather than writing an empty record', async () => {
    const { files } = await run({ name: 'invite.ics', contentType: 'text/calendar' }, { reader: { attachmentTexts: { att1: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR' } } });

    expect(files.written.get(`${FOLDER}/invite.ics.md`)).toContain(NO_TEXT_NOTE);
  });

  it('a shortcut sent as an attachment becomes a document linking where it goes', async () => {
    const { outcome, files } = await run({ name: 'Plans.url' }, { reader: { attachmentRaw: { att1: '[InternetShortcut]\r\nURL=http://intranet.example/plans\r\n' } } });

    expect(outcome).toEqual({ kind: 'converted', outputs: [`${FOLDER}/Plans.url.md`], primary: `${FOLDER}/Plans.url.md`, media: [] });
    expect(files.written.get(`${FOLDER}/Plans.url.md`)).toContain('\n[Plans](http://intranet.example/plans)');
  });

  it('a shortcut attachment the mailbox will not hand over is reported as failed', async () => {
    const { outcome } = await run({ name: 'Plans.url' }, { reader: { failCalls: { attachmentBytes: { kind: 'transient', message: 'timed out' } } } });

    expect(outcome.kind).toBe('failed');
  });

  it('a shortcut attachment whose document cannot be written is reported as failed', async () => {
    const shortcut = '[InternetShortcut]\r\nURL=https://tenant.sharepoint.com/sites/X\r\n';
    const { outcome } = await run({ name: 'Plans.url' }, { reader: { attachmentRaw: { att1: shortcut } }, files: { failWritesMatching: 'Plans.url.md' } });

    expect(outcome.kind).toBe('failed');
  });

  it('an email attached to an email is written from what was rendered of it, having no bytes of its own', async () => {
    const embedded = { kind: 'item' as const, name: 'Customs documents MSDU1691268', contentType: '' };
    const { outcome, files } = await run(embedded, { rendered: '**Subject:** Customs documents\n\nAttached.' });

    expect(outcome).toEqual({
      kind: 'converted',
      outputs: [`${FOLDER}/Customs documents MSDU1691268.md`],
      primary: `${FOLDER}/Customs documents MSDU1691268.md`,
      media: [],
    });
    expect(files.written.get(`${FOLDER}/Customs documents MSDU1691268.md`)).toContain('**Subject:** Customs documents');
  });

  it('an embedded email the library could make nothing of still lands, saying so', async () => {
    const { files } = await run({ kind: 'item', name: 'Empty', contentType: '' }, { rendered: '  ' });

    expect(files.written.get(`${FOLDER}/Empty.md`)).toContain(NO_TEXT_NOTE);
  });

  it('an attachment of a type this tool does not handle is reported', async () => {
    expect((await run({ name: 'Demo.mp4' })).outcome).toEqual({ kind: 'skipped', reason: 'unsupported-type' });
  });

  it('an attachment whose extension names a property of every object, such as x.constructor, is reported as a type this tool does not handle', async () => {
    expect((await run({ name: 'x.constructor' })).outcome).toEqual({ kind: 'skipped', reason: 'unsupported-type' });
    expect((await run({ name: 'x.__proto__' })).outcome).toEqual({ kind: 'skipped', reason: 'unsupported-type' });
  });

  it('an attachment above the size cap is reported rather than stalling the thread', async () => {
    expect((await run({ size: 60 * 1024 * 1024 })).outcome).toEqual({ kind: 'skipped', reason: 'too-large' });
  });

  it('an attachment Microsoft refused to convert is reported with the reason', async () => {
    const { outcome } = await run({}, { reader: { failWith: { kind: 'permanent', status: 415, message: 'cannot convert' } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'permanent: cannot convert' });
  });

  it('a deck whose PDF cannot be rendered is reported before any markdown is written', async () => {
    const { outcome, files } = await run({ name: 'Roadmap.pptx' }, { reader: { failWith: { kind: 'transient', message: 'render timed out' } } });

    expect(outcome.kind).toBe('failed');
    expect(files.written.size).toBe(0);
  });

  it('a photo whose bytes cannot be fetched is reported', async () => {
    const { outcome } = await run({ name: 'Tableau.jpg' }, { reader: { failWith: { kind: 'permanent', status: 404, message: 'gone' } } });

    expect(outcome.kind).toBe('failed');
  });

  it('a deck whose text cannot be read is reported, even though its PDF arrived', async () => {
    const { outcome, files } = await run({ name: 'Roadmap.pptx' }, { reader: { failCalls: { attachmentMarkdown: { kind: 'permanent', message: 'no text' } } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'permanent: no text' });
    expect(files.binary.has(`${FOLDER}/Roadmap.pptx.pdf`)).toBe(true);
    expect(files.written.has(`${FOLDER}/Roadmap.pptx.md`)).toBe(false);
  });

  it('a PDF whose text cannot be read still lands, with a note saying to open the file', async () => {
    const { outcome, files } = await run({ name: 'Contrat.pdf' }, { reader: { failCalls: { attachmentMarkdown: { kind: 'unrenderable', message: 'no text layer' } } } });

    expect(outcome.kind).toBe('converted');
    expect(files.written.get(`${FOLDER}/Contrat.pdf.md`)).toContain('carries no text layer');
  });

  it('a document whose bytes are refused is reported before anything is written', async () => {
    const { outcome, files } = await run({ name: 'Logo.svg' }, { reader: { failCalls: { attachmentBytes: { kind: 'transient', message: 'timeout' } } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'transient: timeout' });
    expect(files.binary.size).toBe(0);
  });

  it('a deck whose PDF is refused is reported before its bytes are written', async () => {
    const { outcome, files } = await run({ name: 'Roadmap.pptx' }, { reader: { failCalls: { attachmentPdf: { kind: 'transient', message: 'render failed' } } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'transient: render failed' });
    expect(files.binary.size).toBe(0);
  });

  it('a knowledge base that cannot be written to is reported rather than losing the attachment', async () => {
    const { outcome } = await run({}, { files: { failWriteWith: { kind: 'write-failed', path: 'kb', message: 'disk full' } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'write-failed: disk full' });
  });

  it('an attachment whose name the filesystem cannot hold is made safe first', async () => {
    const { outcome } = await run({ name: 'Q1/Q2: budget.docx' });

    expect(outcome).toEqual({
      kind: 'converted',
      outputs: [`${FOLDER}/Q1_Q2_ budget.docx`, `${FOLDER}/Q1_Q2_ budget.docx.md`],
      primary: `${FOLDER}/Q1_Q2_ budget.docx.md`,
      media: [],
    });
  });

  it('a deck attachment keeps the text read from it rather than a note', async () => {
    const { files } = await run({ name: 'Roadmap.pptx' }, { reader: { attachmentTexts: { att1: 'Slide content here' } } });

    expect(files.written.get(`${FOLDER}/Roadmap.pptx.md`)).toContain('Slide content here');
  });

  it('a deck attachment whose text is only whitespace lands with a note beside its PDF', async () => {
    const { files } = await run({ name: 'Vide.pptx' }, { reader: { attachmentTexts: { att1: '   ' } } });

    expect(files.written.get(`${FOLDER}/Vide.pptx.md`)).toContain('No text could be read');
  });

  it('a drawing attachment lands with exactly the file and its note, named for the drawing', async () => {
    const { outcome, files } = await run({ name: 'Logo.svg' });

    expect(outcome).toEqual({ kind: 'converted', outputs: [`${FOLDER}/Logo.svg`, `${FOLDER}/Logo.svg.md`], primary: `${FOLDER}/Logo.svg.md`, media: [] });
    expect(files.written.get(`${FOLDER}/Logo.svg.md`)).toContain('image: ./Logo.svg');
  });

  // A reader is sent to the manifest, not to the archive: the zip is kept and still listed, but
  // linking a reader at a binary they have to unzip is not a knowledge base.
  it('an archive attachment lands with the archive file, one markdown per entry, and a manifest to read', async () => {
    const { outcome, files } = await run({ name: 'Livraison.zip' }, { drive: { archiveEntries: [{ path: 'notes.docx', text: '# Notes' }] } });

    expect(outcome).toEqual({
      kind: 'converted',
      outputs: [`${FOLDER}/Livraison/Livraison.zip`, `${FOLDER}/Livraison/notes.docx.md`, `${FOLDER}/Livraison.zip.md`],
      primary: `${FOLDER}/Livraison.zip.md`,
      media: [],
    });
    expect(files.written.get(`${FOLDER}/Livraison.zip.md`)).toContain('- notes.docx — # Notes');
  });

  it('a manifest that cannot be written fails the archive rather than leaving it unreadable', async () => {
    const { outcome } = await run(
      { name: 'Livraison.zip' },
      { drive: { archiveEntries: [{ path: 'notes.docx', text: '# Notes' }] }, files: { failWritesMatching: 'Livraison.zip.md' } }
    );

    expect(outcome).toMatchObject({ kind: 'failed' });
  });
});
