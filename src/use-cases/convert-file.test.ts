import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import { NO_TEXT_NOTE } from '../domain/kb-document.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { ProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import type { ConvertOutcome } from './convert-file.ts';

const item = (over: Partial<DriveItem> = {}): DriveItem => ({
  id: '01ABC',
  name: 'Contrat.docx',
  kind: 'file',
  size: 4096,
  path: 'Projets/Contrat.docx',
  lastModified: '2026-05-12T09:31:00Z',
  cTag: 'c1',
  webUrl: 'https://tenant.sharepoint.com/sites/X/Contrat.docx',
  modifiedBy: 'Jane Doe',
  ...over,
});

const run = async (
  over: Partial<DriveItem>,
  seeds: { reader?: DriveReaderSeed; files?: FilesFakeSeed; pathBudget?: number } = {}
): Promise<{ outcome: ConvertOutcome; files: FilesFake; reader: ReturnType<typeof createDriveReaderFake>; logger: LoggerFake; progress: ProgressFake }> => {
  const files = createFilesFake(seeds.files);
  const reader = createDriveReaderFake(seeds.reader);
  const logger = createLoggerFake();
  const progress = createProgressFake();
  const convert = createConvertFile({ reader, files, clock: createClockFake(), logger, progress, pathBudget: seeds.pathBudget });
  const outcome = await convert({
    item: item(over),
    driveId: 'b!one',
    libraryRoot: 'kb/Espace Contoso/Documents',
    site: 'Espace Contoso',
    library: 'Documents',
    maxBytes: 50 * 1024 * 1024,
  });
  return { outcome, files, reader, logger, progress };
};

describe('converting one document out of a library', () => {
  // The export the audit read lost a document to a path one character too long for Windows.
  it('a document whose path would run past what Windows accepts lands under a shorter name, its extension kept', async () => {
    const { outcome } = await run(
      { name: 'Contrat de service avec le fournisseur principal.docx', path: 'Projets/Contrat de service avec le fournisseur principal.docx' },
      { reader: { markdown: { '01ABC': 'Clause one.' } }, pathBudget: 139 }
    );

    expect(outcome.kind === 'converted' && outcome.outputs).toEqual([
      expect.stringMatching(/^kb\/Espace Contoso\/Documents\/Projets\/Contrat de service avec le fournis-[0-9a-f]{8}\.docx$/),
      expect.stringMatching(/^kb\/Espace Contoso\/Documents\/Projets\/Contrat de service avec le fournis-[0-9a-f]{8}\.docx\.md$/),
    ]);
  });

  it('a Word document lands as markdown under the same folders it had in SharePoint', async () => {
    const { outcome, files } = await run({}, { reader: { markdown: { '01ABC': '# Contrat\n\nClause one.' } } });

    expect(outcome).toEqual({ kind: 'converted', outputs: ['kb/Espace Contoso/Documents/Projets/Contrat.docx', 'kb/Espace Contoso/Documents/Projets/Contrat.docx.md'] });
    expect(files.written.get('kb/Espace Contoso/Documents/Projets/Contrat.docx.md')).toContain('# Contrat');
  });

  it('a workbook in a library is kept as it came, beside the text read out of it', async () => {
    const { outcome, files } = await run({ name: 'Budget.xlsx' }, { reader: { markdown: { '01ABC': '| Q1 | 12 |' } } });
    const folder = 'kb/Espace Contoso/Documents/Projets';

    expect(outcome).toEqual({ kind: 'converted', outputs: [`${folder}/Budget.xlsx`, `${folder}/Budget.xlsx.md`] });
    expect(files.binary.has(`${folder}/Budget.xlsx`)).toBe(true);
    expect(files.written.get(`${folder}/Budget.xlsx.md`)).toContain('original: ./Budget.xlsx');
  });

  it('a saved email in a library is unpacked the way one attached to a mail is', async () => {
    const eml = [
      'Subject: Fwd',
      'Content-Type: multipart/mixed; boundary="B"',
      '',
      '--B',
      'Content-Type: text/plain',
      '',
      'the body',
      '--B',
      'Content-Type: application/pdf; name="x.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      'QUJD',
      '--B--',
    ].join('\r\n');
    const { outcome, files } = await run({ name: 'Fwd.eml' }, { reader: { bytes: { '01ABC': new TextEncoder().encode(eml) } } });
    const folder = 'kb/Espace Contoso/Documents/Projets/Fwd.eml';

    expect(outcome).toEqual({ kind: 'converted', outputs: [`${folder}/Fwd.eml.md`, `${folder}/x.pdf`, `${folder}/x.pdf.md`] });
    expect(files.written.get(`${folder}/Fwd.eml.md`)).toContain('the body');
    expect(files.binary.get(`${folder}/x.pdf`)).toEqual(new Uint8Array([65, 66, 67]));
  });

  // The export the check read lost a saved email to a path of 263 characters: the name stands in the
  // path twice, as the folder and as the note inside it, and only one of them was counted.
  describe('a file unpacked into a folder named for it, deep in its library', () => {
    const deep = 'd'.repeat(60);
    const dir = `kb/Espace Contoso/Documents/${deep}`;
    const long = 'a'.repeat(60);
    const carrying = (part: string): Uint8Array =>
      new TextEncoder().encode(
        [
          'Subject: Fwd',
          'Content-Type: multipart/mixed; boundary="B"',
          '',
          '--B',
          'Content-Type: text/plain',
          '',
          'the body',
          '--B',
          `Content-Type: application/pdf; name="${part}"`,
          'Content-Transfer-Encoding: base64',
          '',
          'QUJD',
          '--B--',
        ].join('\r\n')
      );

    it('a saved email is cut until the folder named for it and the note inside it both fit', async () => {
      const { outcome } = await run({ name: `${long}.eml`, path: `${deep}/${long}.eml` }, { reader: { bytes: { '01ABC': carrying('x.pdf') } }, pathBudget: 259 });
      const note = outcome.kind === 'converted' ? (outcome.outputs[0] ?? '') : '';

      expect(note.slice(dir.length)).toMatch(/^\/(a{44}-[0-9a-f]{8}\.eml)\/\1\.md$/);
      expect(note.length + '.~000000'.length).toBeLessThanOrEqual(259);
    });

    it('an archive is cut until the folder named for it and the archive inside it both fit', async () => {
      const entries = [{ path: 'notes.docx', text: '# Notes' }];
      const { outcome } = await run({ name: `${long}.zip`, path: `${deep}/${long}.zip` }, { reader: { archiveEntries: entries }, pathBudget: 259 });

      expect(outcome.kind === 'converted' && outcome.outputs[0]?.slice(dir.length)).toMatch(/^\/(a{44}-[0-9a-f]{8}\.zip)\/\1$/);
    });

    it('a file a saved email carried is cut to fit its folder, and its text lands beside it under the same name', async () => {
      const { outcome } = await run({ name: 'Fwd.eml', path: `${deep}/Fwd.eml` }, { reader: { bytes: { '01ABC': carrying(`${'p'.repeat(150)}.pdf`) } }, pathBudget: 259 });

      expect(outcome.kind === 'converted' && outcome.outputs.slice(1).map((path) => path.slice(dir.length))).toEqual([
        expect.stringMatching(/^\/Fwd\.eml\/p{94}-[0-9a-f]{8}\.pdf$/),
        expect.stringMatching(/^\/Fwd\.eml\/p{94}-[0-9a-f]{8}\.pdf\.md$/),
      ]);
    });
  });

  it('a file a saved email carries with no name, and a type that names a property of every object, lands as a file of no known kind', async () => {
    const eml = [
      'Subject: Fwd',
      'Content-Type: multipart/mixed; boundary="B"',
      '',
      '--B',
      'Content-Type: text/plain',
      '',
      'the body',
      '--B',
      'Content-Type: constructor',
      'Content-Transfer-Encoding: base64',
      '',
      'QUJD',
      '--B',
      'Content-Type: __proto__',
      'Content-Transfer-Encoding: base64',
      '',
      'QUJD',
      '--B--',
    ].join('\r\n');
    const { files } = await run({ name: 'Fwd.eml' }, { reader: { bytes: { '01ABC': new TextEncoder().encode(eml) } } });
    const folder = 'kb/Espace Contoso/Documents/Projets/Fwd.eml';

    expect(files.binary.get(`${folder}/part-2.bin`)).toEqual(new Uint8Array([65, 66, 67]));
    expect(files.binary.get(`${folder}/part-3.bin`)).toEqual(new Uint8Array([65, 66, 67]));
  });

  it('a saved email in a library the source refused to hand over is reported', async () => {
    const { outcome } = await run({ name: 'Fwd.eml' }, { reader: { failWith: { kind: 'transient', message: 'timed out' } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'transient: timed out' });
  });

  it('a saved email in a library holding no message of its own still lands, saying so', async () => {
    const { files } = await run({ name: 'Fwd.eml' }, { reader: { bytes: { '01ABC': new TextEncoder().encode('') } } });

    expect(files.written.get('kb/Espace Contoso/Documents/Projets/Fwd.eml/Fwd.eml.md')).toContain(NO_TEXT_NOTE);
  });

  it('a saved email in a library whose text travelled 8-bit in UTF-8 keeps every letter it carried', async () => {
    const eml = ['Subject: Fwd', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', 'Le contrat signé, 合同.'].join('\r\n');
    const { files } = await run({ name: 'Fwd.eml' }, { reader: { bytes: { '01ABC': new TextEncoder().encode(eml) } } });

    expect(files.written.get('kb/Espace Contoso/Documents/Projets/Fwd.eml/Fwd.eml.md')).toContain('Le contrat signé, 合同.');
  });

  it('a saved email in a library whose message is only white space lands saying so', async () => {
    const eml = ['Content-Type: text/plain', '', '   '].join('\r\n');
    const { files } = await run({ name: 'Fwd.eml' }, { reader: { bytes: { '01ABC': new TextEncoder().encode(eml) } } });

    expect(files.written.get('kb/Espace Contoso/Documents/Projets/Fwd.eml/Fwd.eml.md')).toContain(NO_TEXT_NOTE);
  });

  // The same email attached to a mail loses the wrapper, so it does in a library too.
  it('a saved email in a library gives each link Outlook wrapped as where it goes', async () => {
    const wrapped = 'https://nam02.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Foffer&data=05%7C02&reserved=0';
    const eml = ['Subject: Offer', 'Content-Type: text/plain', '', `See ${wrapped}`].join('\r\n');
    const { files } = await run({ name: 'Offer.eml' }, { reader: { bytes: { '01ABC': new TextEncoder().encode(eml) } } });

    expect(files.written.get('kb/Espace Contoso/Documents/Projets/Offer.eml/Offer.eml.md')).toContain('See https://example.com/offer');
  });

  it('a saved email in a library whose message cannot be written is reported', async () => {
    const eml = ['Subject: Fwd', 'Content-Type: text/plain', '', 'body'].join('\r\n');
    const { outcome } = await run({ name: 'Fwd.eml' }, { reader: { bytes: { '01ABC': new TextEncoder().encode(eml) } }, files: { failWritesMatching: 'Fwd.eml.md' } });

    expect(outcome.kind).toBe('failed');
  });

  it('a file inside a saved email in a library that nothing can read keeps the file', async () => {
    const eml = [
      'Subject: Fwd',
      'Content-Type: multipart/mixed; boundary="B"',
      '',
      '--B',
      'Content-Type: application/pdf; name="x.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      'QUJD',
      '--B--',
    ].join('\r\n');
    const { outcome, files } = await run(
      { name: 'Fwd.eml' },
      { reader: { bytes: { '01ABC': new TextEncoder().encode(eml) }, failItems: { '01ABC': { kind: 'permanent', message: 'no' } } } }
    );

    expect(outcome.kind).toBe('failed');
    expect(files.binary.has('kb/Espace Contoso/Documents/Projets/Fwd.eml/x.pdf')).toBe(false);
  });

  it('a file inside a saved email in a library that cannot be written is reported', async () => {
    const eml = [
      'Subject: Fwd',
      'Content-Type: multipart/mixed; boundary="B"',
      '',
      '--B',
      'Content-Type: application/pdf; name="x.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      'QUJD',
      '--B--',
    ].join('\r\n');
    const { outcome } = await run({ name: 'Fwd.eml' }, { reader: { bytes: { '01ABC': new TextEncoder().encode(eml) } }, files: { failWritesMatching: 'x.pdf' } });

    expect(outcome.kind).toBe('failed');
  });

  it('a workbook in a library the source read as empty says so', async () => {
    const { files } = await run({ name: 'Budget.xlsx' }, { reader: { markdown: { '01ABC': '   ' } } });

    expect(files.written.get('kb/Espace Contoso/Documents/Projets/Budget.xlsx.md')).toContain(NO_TEXT_NOTE);
  });

  it('a workbook in a library whose conversion was stopped at the time limit fails alone with that reason, and nothing is written for it', async () => {
    const stopped = { kind: 'permanent', message: 'the conversion took longer than 120 s and was stopped' } as const;
    const { outcome, files } = await run({ name: 'Raw Data.xlsx', path: 'Projets/Raw Data.xlsx' }, { reader: { failMarkdown: stopped } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'permanent: the conversion took longer than 120 s and was stopped' });
    expect([...files.written.keys()]).toHaveLength(0);
  });

  it('a workbook in a library that cannot be written is reported rather than left as text alone', async () => {
    const { outcome } = await run({ name: 'Budget.xlsx' }, { files: { failWritesMatching: 'Budget.xlsx' } });

    expect(outcome.kind).toBe('failed');
  });

  it('a meeting invitation in a library is read down to the meeting', async () => {
    const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'SUMMARY:Kick-off', 'DTSTART:20260812T060000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const { outcome, files } = await run({ name: 'invite.ics' }, { reader: { markdown: { '01ABC': ics } } });
    const written = files.written.get('kb/Espace Contoso/Documents/Projets/invite.ics.md') ?? '';

    expect(written).toContain('## Kick-off');
    expect(written).not.toContain('BEGIN:VEVENT');
    // The one document it produces, named. An invitation keeps no copy of the file it came from:
    // the fields are the whole of it, and the `.ics` around them says nothing a reader wants.
    expect(outcome).toEqual({ kind: 'converted', outputs: ['kb/Espace Contoso/Documents/Projets/invite.ics.md'] });
  });

  // An invitation the library passes through with nothing in it still gets a document saying so,
  // rather than a file holding an empty string, which reads as a conversion that worked.
  it('an invitation with no fields to read is written as a note, not as an empty document', async () => {
    const { files } = await run({ name: 'invite.ics' }, { reader: { markdown: { '01ABC': 'BEGIN:VCALENDAR\nEND:VCALENDAR' } } });
    const written = files.written.get('kb/Espace Contoso/Documents/Projets/invite.ics.md') ?? '';

    expect(written).toContain('No text could be read from this file');
  });

  const SHORTCUT = { name: 'Plan de projet v1.2.url', path: 'Projets/Plan de projet v1.2.url' };
  const SHORTCUT_DOCUMENT = 'kb/Espace Contoso/Documents/Projets/Plan de projet v1.2.url.md';
  const shortcutTo = (target: string): DriveReaderSeed => ({ bytes: { '01ABC': new TextEncoder().encode(`[InternetShortcut]\r\nURL=${target}\r\n`) } });

  it('a shortcut in a library becomes a document linking where it goes', async () => {
    const { outcome, files } = await run(SHORTCUT, { reader: shortcutTo('https://tenant.sharepoint.com/sites/X/Shared%20Documents/Plans') });

    expect(outcome).toEqual({ kind: 'converted', outputs: [SHORTCUT_DOCUMENT] });
    expect(files.written.get(SHORTCUT_DOCUMENT)).toContain('\n[Plan de projet v1.2](https://tenant.sharepoint.com/sites/X/Shared%20Documents/Plans)');
  });

  it('a shortcut to something that is not a web address is written as a note rather than a link', async () => {
    const { files } = await run(SHORTCUT, { reader: shortcutTo('file:///C:/Plans/Plan.docx') });

    expect(files.written.get(SHORTCUT_DOCUMENT)).toContain(NO_TEXT_NOTE);
  });

  it('a shortcut that names no address at all is written as a note', async () => {
    const { files } = await run(SHORTCUT, { reader: { bytes: { '01ABC': new TextEncoder().encode('[InternetShortcut]\r\nIconIndex=0\r\n') } } });

    expect(files.written.get(SHORTCUT_DOCUMENT)).toContain(NO_TEXT_NOTE);
  });

  it('a shortcut the library will not hand over is reported as failed, to be tried again', async () => {
    const { outcome } = await run(SHORTCUT, { reader: { failWith: { kind: 'transient', message: 'timed out' } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'transient: timed out' });
  });

  it('a shortcut whose document cannot be written is reported as failed', async () => {
    const { outcome } = await run(SHORTCUT, { reader: shortcutTo('https://tenant.sharepoint.com/sites/X'), files: { failWritesMatching: 'v1.2.url.md' } });

    expect(outcome.kind).toBe('failed');
  });

  it('the markdown carries where it came from, when it changed and who changed it', async () => {
    const { files } = await run({});
    const written = files.written.get('kb/Espace Contoso/Documents/Projets/Contrat.docx.md') ?? '';

    expect(written).toContain('source: https://tenant.sharepoint.com/sites/X/Contrat.docx');
    expect(written).toContain('path: Projets/Contrat.docx');
    expect(written).toContain('modified_by: Jane Doe');
    expect(written).toContain('synced_at: "2026-07-23T14:00:00Z"');
  });

  it('the markdown names the ids of the file, which stay the same when the file moves', async () => {
    const { files } = await run({});
    const written = files.written.get('kb/Espace Contoso/Documents/Projets/Contrat.docx.md') ?? '';

    expect(written).toContain('item_id: "01ABC"\ndrive_id: b!one\n');
  });

  it('a document at the top of the library lands directly in the library folder', async () => {
    const { outcome } = await run({ name: 'Note.docx', path: 'Note.docx' });

    expect(outcome).toEqual({ kind: 'converted', outputs: ['kb/Espace Contoso/Documents/Note.docx', 'kb/Espace Contoso/Documents/Note.docx.md'] });
  });

  it('a name the filesystem cannot hold is made safe before anything is written', async () => {
    const { outcome } = await run({ name: 'Q1/Q2.docx', path: 'Projets: 2026/Q1/Q2.docx' });

    expect(outcome).toEqual({
      kind: 'converted',
      outputs: ['kb/Espace Contoso/Documents/Projets_ 2026/Q1/Q1_Q2.docx', 'kb/Espace Contoso/Documents/Projets_ 2026/Q1/Q1_Q2.docx.md'],
    });
  });

  it('a document that converted to nothing still lands, with a note in place of the text', async () => {
    const { files } = await run({}, { reader: { markdown: { '01ABC': '   ' } } });

    expect(files.written.get('kb/Espace Contoso/Documents/Projets/Contrat.docx.md')).toContain('No text could be read');
  });

  it('a deck lands as markdown for its text and a PDF for its slides, each pointing at the other', async () => {
    const { outcome, files } = await run({ name: 'Roadmap.pptx', path: 'Roadmap.pptx' });

    expect(outcome).toEqual({ kind: 'converted', outputs: ['kb/Espace Contoso/Documents/Roadmap.pptx.pdf', 'kb/Espace Contoso/Documents/Roadmap.pptx.md'] });
    expect(files.written.get('kb/Espace Contoso/Documents/Roadmap.pptx.md')).toContain('pdf: ./Roadmap.pptx.pdf');
    expect(files.binary.has('kb/Espace Contoso/Documents/Roadmap.pptx.pdf')).toBe(true);
  });

  it('a deck the source will not render as a PDF still lands as its text, saying why the slides are missing', async () => {
    const { outcome, files } = await run(
      { name: 'Roadmap.pptx', path: 'Roadmap.pptx' },
      { reader: { markdown: { '01ABC': '## Slide 1' }, failPdf: { kind: 'unrenderable', message: 'HTTP 406 with no error body (path: /transform/pdf)' } } }
    );
    const written = files.written.get('kb/Espace Contoso/Documents/Roadmap.pptx.md') ?? '';

    expect(outcome).toEqual({
      kind: 'converted',
      outputs: ['kb/Espace Contoso/Documents/Roadmap.pptx.md'],
      lost: 'the slides could not be rendered: unrenderable: HTTP 406 with no error body (path: /transform/pdf)',
    });
    expect(written).toContain('## Slide 1');
    expect(written).toContain('could not be rendered');
    expect(written).not.toContain('pdf: ./Roadmap.pptx.pdf');
    expect(files.binary.has('kb/Espace Contoso/Documents/Roadmap.pptx.pdf')).toBe(false);
  });

  it('a deck the source refused to render says so in the log, since nothing on disk records the refusal', async () => {
    const { logger } = await run(
      { name: 'Roadmap.pptx', path: 'Roadmap.pptx' },
      { reader: { markdown: { '01ABC': '## Slide 1' }, failPdf: { kind: 'unrenderable', message: 'HTTP 406' } } }
    );

    expect(logger.calls.some((call) => call.event === 'render.refused')).toBe(true);
  });

  it('a deck whose slides were refused and whose text cannot be read either is reported, not written half', async () => {
    const { outcome, files } = await run(
      { name: 'Roadmap.pptx', path: 'Roadmap.pptx' },
      { reader: { failItems: { '01ABC': { kind: 'permanent', message: 'cannot convert' } }, failPdf: { kind: 'unrenderable', message: 'HTTP 406' } } }
    );

    expect(outcome).toEqual({ kind: 'failed', reason: 'permanent: cannot convert' });
    expect(files.written.has('kb/Espace Contoso/Documents/Roadmap.pptx.md')).toBe(false);
  });

  it('the note about missing slides sits against the text, with no blank run between them', async () => {
    const { files } = await run(
      { name: 'Roadmap.pptx', path: 'Roadmap.pptx' },
      { reader: { markdown: { '01ABC': '   \n## Slide 1\n   ' }, failPdf: { kind: 'unrenderable', message: 'HTTP 406' } } }
    );
    const body = (files.written.get('kb/Espace Contoso/Documents/Roadmap.pptx.md') ?? '').split('---').slice(2).join('---').trim();

    expect(body.endsWith('## Slide 1')).toBe(true);
  });

  it('a deck in the old format that will not render is reported, since that render is where its text lives', async () => {
    const { outcome, files } = await run({ name: 'Vieux.ppt', path: 'Vieux.ppt' }, { reader: { failPdf: { kind: 'unrenderable', message: 'HTTP 406' } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'unrenderable: HTTP 406' });
    expect(files.written.has('kb/Espace Contoso/Documents/Vieux.ppt.md')).toBe(false);
  });

  it('a deck in the old format has its text read back from the PDF, since nothing else can read it', async () => {
    const { outcome, files } = await run({ name: 'Vieux.ppt', path: 'Vieux.ppt' });
    const reader = files.written.get('kb/Espace Contoso/Documents/Vieux.ppt.md') ?? '';

    expect(outcome.kind).toBe('converted');
    expect(reader).toContain('converted kb/Espace Contoso/Documents/Vieux.ppt.pdf');
  });

  it('a PDF is kept as it is, with its text beside it and a pointer back to the file', async () => {
    const { outcome, files } = await run({ name: 'Contrat.pdf', path: 'Contrat.pdf' });

    expect(outcome).toEqual({ kind: 'converted', outputs: ['kb/Espace Contoso/Documents/Contrat.pdf', 'kb/Espace Contoso/Documents/Contrat.pdf.md'] });
    expect(files.written.get('kb/Espace Contoso/Documents/Contrat.pdf.md')).toContain('pdf: ./Contrat.pdf');
  });

  it('a scanned PDF says so, so a reader knows to look at the pages rather than the text', async () => {
    const { files } = await run({ name: 'Scan.pdf', path: 'Scan.pdf' }, { reader: { markdown: { '01ABC': '' } } });
    const written = files.written.get('kb/Espace Contoso/Documents/Scan.pdf.md') ?? '';

    expect(written).toContain('carries no text layer');
    expect(written).not.toContain('## Images');
  });

  // Pinned whole: the note, then a bare link to each page, with no text under it.
  it('a scanned PDF keeps the picture of each page beside its note and links it, when it carries no text layer', async () => {
    const { files, progress } = await run(
      { name: 'Scan.pdf', path: 'Scan.pdf' },
      { reader: { markdown: { '01ABC': '' }, images: { '01ABC': [{ path: 'pdf/page1/img_p0_1.png', bytes: new Uint8Array([1, 2, 3]) }] } } }
    );
    const written = files.written.get('kb/Espace Contoso/Documents/Scan.pdf.md') ?? '';

    expect(written).toEndWith('\n\n## Images\n\n![image-01.png](./Scan.pdf.media/image-01.png)\n');
    expect(written).toContain('carries no text layer');
    expect(files.binary.has('kb/Espace Contoso/Documents/Scan.pdf.media/image-01.png')).toBe(true);
    expect(progress.details).toContainEqual({ label: 'Scan.pdf', what: 'saving picture 1/1' });
  });

  it('a scanned PDF whose page cannot be written is reported as failed, so no document claims to hold it', async () => {
    const { outcome } = await run(
      { name: 'Scan.pdf', path: 'Scan.pdf' },
      {
        reader: { markdown: { '01ABC': '' }, images: { '01ABC': [{ path: 'pdf/page1/img_p0_1.png', bytes: new Uint8Array([1, 2, 3]) }] } },
        files: { failByteWritesMatching: '.media/' },
      }
    );

    expect(outcome).toEqual({ kind: 'failed', reason: 'write-failed: cannot write kb/Espace Contoso/Documents/Scan.pdf.media/image-01.png' });
  });

  it('a scanned PDF the source refuses to read as text still keeps and links its pages', async () => {
    const { outcome, files } = await run(
      { name: 'Scan.pdf', path: 'Scan.pdf' },
      {
        reader: {
          failMarkdown: { kind: 'unrenderable', message: 'pdf has no extractable text layer' },
          images: { '01ABC': [{ path: 'pdf/page1/img_p0_1.png', bytes: new Uint8Array([1, 2, 3]) }] },
        },
      }
    );
    const written = files.written.get('kb/Espace Contoso/Documents/Scan.pdf.md') ?? '';

    expect(outcome).toEqual({
      kind: 'converted',
      outputs: ['kb/Espace Contoso/Documents/Scan.pdf', 'kb/Espace Contoso/Documents/Scan.pdf.media/image-01.png', 'kb/Espace Contoso/Documents/Scan.pdf.md'],
    });
    expect(written).toContain('![image-01.png](./Scan.pdf.media/image-01.png)');
  });

  it('a scanned PDF whose pages the source will not hand over is still written, with nothing standing in for its text', async () => {
    const { outcome, files } = await run(
      { name: 'Scan.pdf', path: 'Scan.pdf' },
      { reader: { failMarkdown: { kind: 'unrenderable', message: 'pdf has no extractable text layer' }, failImages: { kind: 'permanent', message: 'no pages here' } } }
    );
    const written = files.written.get('kb/Espace Contoso/Documents/Scan.pdf.md') ?? '';

    expect(outcome).toEqual({
      kind: 'converted',
      outputs: ['kb/Espace Contoso/Documents/Scan.pdf', 'kb/Espace Contoso/Documents/Scan.pdf.md'],
      lost: 'the pages could not be read: permanent: no pages here',
    });
    expect(written).toContain('carries no text layer');
    expect(written).not.toContain('## Images');
  });

  it('a PDF the source refuses for any other reason is reported as failed, so the next run asks for it again', async () => {
    const { outcome, files } = await run({ name: 'Scan.pdf', path: 'Scan.pdf' }, { reader: { failMarkdown: { kind: 'permanent', status: 404, message: 'item not found' } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'permanent: item not found' });
    expect(files.written.has('kb/Espace Contoso/Documents/Scan.pdf.md')).toBe(false);
  });

  it('a PDF that already has a text layer keeps that text, and its pages are not asked for', async () => {
    const { files, reader } = await run({ name: 'Contrat.pdf', path: 'Contrat.pdf' }, { reader: { markdown: { '01ABC': 'The real text layer.' } } });
    const written = files.written.get('kb/Espace Contoso/Documents/Contrat.pdf.md') ?? '';

    expect(written).toContain('The real text layer.');
    expect(written).not.toContain('carries no text layer');
    expect(reader.calls.some((call) => call.startsWith('images:'))).toBe(false);
  });

  it('a PDF whose text layer is only whitespace is treated as scanned, with the note and its pages linked', async () => {
    const { files } = await run(
      { name: 'Scan.pdf', path: 'Scan.pdf' },
      { reader: { markdown: { '01ABC': '   ' }, images: { '01ABC': [{ path: 'pdf/page1/img_p0_1.png', bytes: new Uint8Array([1, 2, 3]) }] } } }
    );
    const written = files.written.get('kb/Espace Contoso/Documents/Scan.pdf.md') ?? '';

    expect(written).toContain('carries no text layer');
    expect(written).toContain('![image-01.png](./Scan.pdf.media/image-01.png)');
  });

  it('a photo is kept as it is, with a companion that names it and says that ask-marcel-office-sync does not read the text of a picture', async () => {
    const { outcome, files } = await run({ name: 'Tableau.jpg', path: 'Tableau.jpg' });
    const written = files.written.get('kb/Espace Contoso/Documents/Tableau.jpg.md') ?? '';

    expect(outcome.kind).toBe('converted');
    expect(written).toContain('image: ./Tableau.jpg');
    expect(written).toContain('ask-marcel-office-sync does not read the text of a picture');
    expect(written).not.toContain('No text could be read');
    expect(written).not.toContain('ocr:');
  });

  it('a drawing is kept as it is, with a note telling a reader to open the file', async () => {
    const { outcome, files } = await run({ name: 'Logo.svg', path: 'Logo.svg' });

    expect(outcome.kind).toBe('converted');
    expect(files.written.get('kb/Espace Contoso/Documents/Logo.svg.md')).toContain('Open the file beside this note');
  });

  it('an archive becomes a folder holding one markdown file per document inside it', async () => {
    const entries = [
      { path: 'notes.docx', text: '# Notes' },
      { path: 'sous-dossier/deck.pptx', text: '## Slide 1' },
    ];
    const { outcome, files } = await run({ name: 'Livraison.zip', path: 'Livraison.zip' }, { reader: { archiveEntries: entries } });

    expect(outcome.kind).toBe('converted');
    expect(files.written.get('kb/Espace Contoso/Documents/Livraison.zip/notes.docx.md')).toContain('# Notes');
    expect(files.written.get('kb/Espace Contoso/Documents/Livraison.zip/sous-dossier/deck.pptx.md')).toContain('## Slide 1');
  });

  // A report saved as web pages and zipped as its folder: unpacked into `Livraison.zip/`, the folder only
  // repeats the name of the archive, and each page links to the others by their own names.
  it('an archive of one folder named for it unpacks without that folder, and its pages link to each other', async () => {
    const entries = [
      { path: 'Livraison/index.html', text: 'See [Week 2](pages/week2.html).' },
      { path: 'Livraison/pages/week2.html', text: 'Back to [the summary](../index.html).' },
    ];
    const { files } = await run({ name: 'Livraison.zip', path: 'Livraison.zip' }, { reader: { archiveEntries: entries } });

    expect(files.written.get('kb/Espace Contoso/Documents/Livraison.zip/index.html.md')).toContain('See [Week 2](pages/week2.html.md).');
    expect(files.written.get('kb/Espace Contoso/Documents/Livraison.zip/pages/week2.html.md')).toContain('Back to [the summary](../index.html.md).');
  });

  // The folder is compared with the name the archive has at the source, not with the name ask-marcel-office-sync made
  // safe or cut for the path.
  it('an archive whose name ask-marcel-office-sync made safe still unpacks without the folder named for it', async () => {
    const entries = [{ path: 'Plans: Q3/notes.docx', text: '# Notes' }];
    const { files } = await run({ name: 'Plans: Q3.zip', path: 'Plans: Q3.zip' }, { reader: { archiveEntries: entries } });

    expect(files.written.get('kb/Espace Contoso/Documents/Plans_ Q3.zip/notes.docx.md')).toContain('# Notes');
  });

  // The library reads the first 100 members of a larger archive.
  it('an archive the library read in part says how many of its files stay in it', async () => {
    const entries = Object.assign([{ path: 'notes.docx', text: '# Notes' }], { totalEntries: 150 });
    const { outcome } = await run({ name: 'Livraison.zip', path: 'Livraison.zip' }, { reader: { archiveEntries: entries } });

    expect(outcome).toMatchObject({ kind: 'converted', leftOut: { read: 1, total: 150 } });
  });

  it('a file inside an archive records where it sat in the archive', async () => {
    const { files } = await run({ name: 'Livraison.zip', path: 'Livraison.zip' }, { reader: { archiveEntries: [{ path: 'notes.docx', text: '# Notes' }] } });

    expect(files.written.get('kb/Espace Contoso/Documents/Livraison.zip/notes.docx.md')).toContain('zip_entry: notes.docx');
  });

  it('a link Outlook wrapped in a file of an archive reads as where it goes', async () => {
    const wrapped = 'https://nam02.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fagenda&data=05%7C02%7Cx&reserved=0';
    const { files } = await run({ name: 'Livraison.zip', path: 'Livraison.zip' }, { reader: { archiveEntries: [{ path: 'notes.html', text: `See ${wrapped}` }] } });

    expect(files.written.get('kb/Espace Contoso/Documents/Livraison.zip/notes.html.md')).toContain('See https://example.com/agenda');
  });

  it('a file inside an archive that could not be converted keeps the reason in its place', async () => {
    const { files } = await run({ name: 'Livraison.zip', path: 'Livraison.zip' }, { reader: { archiveEntries: [{ path: 'video.mp4', note: 'unsupported entry' }] } });

    expect(files.written.get('kb/Espace Contoso/Documents/Livraison.zip/video.mp4.md')).toContain('unsupported entry');
  });

  it('a rich-text document is rendered to PDF first, then read back from it', async () => {
    const { outcome, files } = await run({ name: 'Note.rtf', path: 'Note.rtf' });

    expect(outcome).toEqual({ kind: 'converted', outputs: ['kb/Espace Contoso/Documents/Note.rtf.pdf', 'kb/Espace Contoso/Documents/Note.rtf.md'] });
    expect(files.written.get('kb/Espace Contoso/Documents/Note.rtf.md')).toContain('converted kb/Espace Contoso/Documents/Note.rtf.pdf');
  });

  it('a deck whose text is read straight from SharePoint does not go through the PDF', async () => {
    const { files } = await run({ name: 'Roadmap.pptx', path: 'Roadmap.pptx' }, { reader: { markdown: { '01ABC': '## Slide 1' } } });

    expect(files.written.get('kb/Espace Contoso/Documents/Roadmap.pptx.md')).toContain('## Slide 1');
  });

  it('a deck that produced no text at all still lands, with a note and its PDF', async () => {
    const { outcome, files } = await run({ name: 'Vide.pptx', path: 'Vide.pptx' }, { reader: { markdown: { '01ABC': '' } } });

    expect(outcome.kind).toBe('converted');
    expect(files.written.get('kb/Espace Contoso/Documents/Vide.pptx.md')).toContain('No text could be read');
  });

  it('a deck whose PDF cannot be rendered is reported, and no markdown claims to describe it', async () => {
    const { outcome, files } = await run({ name: 'Roadmap.pptx', path: 'Roadmap.pptx' }, { reader: { failWith: { kind: 'transient', message: 'render timed out' } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'transient: render timed out' });
    expect(files.written.size).toBe(0);
  });

  it('a PDF whose bytes cannot be fetched is reported rather than leaving a lone markdown file', async () => {
    const { outcome, files } = await run({ name: 'Contrat.pdf', path: 'Contrat.pdf' }, { reader: { failWith: { kind: 'permanent', status: 404, message: 'gone' } } });

    expect(outcome.kind).toBe('failed');
    expect(files.written.size).toBe(0);
  });

  // The three kinds whose failure had never been exercised. Each reads the source before it writes
  // anything, so a refusal there has to end the conversion rather than leave a document behind
  // saying the file held nothing.
  it('a workbook the source will not read is reported, not written as an empty one', async () => {
    const { outcome, files } = await run({ name: 'Budget.xlsx', path: 'Budget.xlsx' }, { reader: { failWith: { kind: 'transient', message: 'timed out' } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'transient: timed out' });
    expect(files.written.size).toBe(0);
  });

  it('an invitation the source will not read is reported, not written as an empty one', async () => {
    const { outcome, files } = await run({ name: 'Kick-off.ics', path: 'Kick-off.ics' }, { reader: { failWith: { kind: 'permanent', status: 404, message: 'gone' } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'permanent: gone' });
    expect(files.written.size).toBe(0);
  });

  it('a photo whose bytes cannot be fetched is reported rather than left half written', async () => {
    const { outcome } = await run({ name: 'Tableau.jpg', path: 'Tableau.jpg' }, { reader: { failWith: { kind: 'permanent', status: 404, message: 'gone' } } });

    expect(outcome.kind).toBe('failed');
  });

  it('a drawing whose bytes cannot be fetched is reported', async () => {
    const { outcome } = await run({ name: 'Logo.svg', path: 'Logo.svg' }, { reader: { failWith: { kind: 'permanent', status: 404, message: 'gone' } } });

    expect(outcome.kind).toBe('failed');
  });

  it('an archive whose bytes cannot be fetched is reported', async () => {
    const { outcome } = await run({ name: 'Livraison.zip', path: 'Livraison.zip' }, { reader: { failWith: { kind: 'permanent', status: 404, message: 'gone' } } });

    expect(outcome.kind).toBe('failed');
  });

  it('the archive itself is kept beside what was unpacked from it', async () => {
    const { outcome, files } = await run({ name: 'Livraison.zip', path: 'Projets/Livraison.zip' }, { reader: { archiveEntries: [{ path: 'notes.docx', text: '# Notes' }] } });

    expect(outcome.kind === 'converted' && outcome.outputs[0]).toBe('kb/Espace Contoso/Documents/Projets/Livraison.zip/Livraison.zip');
    expect(files.binary.has('kb/Espace Contoso/Documents/Projets/Livraison.zip/Livraison.zip')).toBe(true);
  });

  it('an entry with neither text nor reason still lands, so nothing inside an archive disappears', async () => {
    const { files } = await run({ name: 'Livraison.zip', path: 'Livraison.zip' }, { reader: { archiveEntries: [{ path: 'mystere.bin' }] } });

    expect(files.written.get('kb/Espace Contoso/Documents/Livraison.zip/mystere.bin.md')).toContain('No text could be read');
  });

  it('an archive that cannot be unpacked is reported after its bytes were kept', async () => {
    const { outcome } = await run({ name: 'Livraison.zip', path: 'Livraison.zip' }, { reader: { failItems: {}, archiveEntries: undefined, failWith: undefined } });

    expect(outcome.kind).toBe('converted');
  });

  it('a video is reported as a type this tool does not handle', async () => {
    expect((await run({ name: 'Demo.mp4', path: 'Demo.mp4' })).outcome).toEqual({ kind: 'skipped', reason: 'unsupported-type' });
  });

  it('a document whose extension names a property of every object, such as Notes.constructor, is reported as a type this tool does not handle', async () => {
    expect((await run({ name: 'Notes.constructor', path: 'Notes.constructor' })).outcome).toEqual({ kind: 'skipped', reason: 'unsupported-type' });
    expect((await run({ name: 'Notes.__proto__', path: 'Notes.__proto__' })).outcome).toEqual({ kind: 'skipped', reason: 'unsupported-type' });
  });

  it('a document far above the size cap is reported rather than stalling the run', async () => {
    expect((await run({ size: 60 * 1024 * 1024 })).outcome).toEqual({ kind: 'skipped', reason: 'too-large' });
  });

  it('a document Microsoft refused to convert is reported with the reason', async () => {
    const { outcome } = await run({}, { reader: { failWith: { kind: 'permanent', status: 423, message: 'file is locked' } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'permanent: file is locked' });
  });

  it('a knowledge base that cannot be written to is reported rather than silently losing the document', async () => {
    const { outcome } = await run({}, { files: { failWriteWith: { kind: 'write-failed', path: 'kb', message: 'disk full' } } });

    expect(outcome).toEqual({ kind: 'failed', reason: 'write-failed: disk full' });
  });

  it('a deck reads its text back from the file it named, not from an empty request', async () => {
    const { files } = await run({ name: 'Roadmap.pptx', path: 'Roadmap.pptx' });

    expect(files.written.get('kb/Espace Contoso/Documents/Roadmap.pptx.md')).toContain('converted 01ABC');
  });

  it('a deck whose text is only whitespace still lands with a note beside its PDF', async () => {
    const { files } = await run({ name: 'Vide.pptx', path: 'Vide.pptx' }, { reader: { markdown: { '01ABC': '   ' } } });

    expect(files.written.get('kb/Espace Contoso/Documents/Vide.pptx.md')).toContain('No text could be read');
  });

  it('a photo lands with exactly the picture and its companion, nothing more', async () => {
    const { outcome } = await run({ name: 'Tableau.jpg', path: 'Tableau.jpg' });

    expect(outcome).toEqual({ kind: 'converted', outputs: ['kb/Espace Contoso/Documents/Tableau.jpg', 'kb/Espace Contoso/Documents/Tableau.jpg.md'] });
  });

  it('a drawing lands with exactly the file and its note, each named for the drawing', async () => {
    const { outcome, files } = await run({ name: 'Logo.svg', path: 'Logo.svg' });

    expect(outcome).toEqual({ kind: 'converted', outputs: ['kb/Espace Contoso/Documents/Logo.svg', 'kb/Espace Contoso/Documents/Logo.svg.md'] });
    expect(files.written.get('kb/Espace Contoso/Documents/Logo.svg.md')).toContain('image: ./Logo.svg');
  });

  it('an archive lands with the archive file and one markdown per entry, in order', async () => {
    const { outcome } = await run({ name: 'Livraison.zip', path: 'Livraison.zip' }, { reader: { archiveEntries: [{ path: 'notes.docx', text: '# Notes' }] } });

    expect(outcome).toEqual({
      kind: 'converted',
      outputs: ['kb/Espace Contoso/Documents/Livraison.zip/Livraison.zip', 'kb/Espace Contoso/Documents/Livraison.zip/notes.docx.md'],
      primary: 'kb/Espace Contoso/Documents/Livraison.zip',
    });
  });
});

describe('saying what a conversion is doing while it does it', () => {
  it('each stage of converting one document is reported under that document name', async () => {
    const { progress } = await run({}, { reader: { markdown: { '01ABC': 'Body ![](data:image/png;base64,AQ==) and ![](data:image/png;base64,Ag==).' } } });

    expect(progress.details.map((entry) => entry.label)).toEqual(['Projets/Contrat.docx', 'Projets/Contrat.docx', 'Projets/Contrat.docx']);
    expect(progress.details.map((entry) => entry.what)).toEqual(['reading the text', 'saving picture 1/2', 'saving picture 2/2']);
  });

  // A workbook gives its pictures apart from its text, and the wait for them is a step of its own.
  it('a workbook says it is taking out its pictures, and which one it is saving', async () => {
    const images = {
      '01ABC': [
        { path: 'xl/media/image1.png', bytes: new Uint8Array([1]) },
        { path: 'xl/media/image2.png', bytes: new Uint8Array([2]) },
      ],
    };
    const { progress } = await run({ name: 'Budget.xlsx', path: 'Projets/Budget.xlsx' }, { reader: { images, markdown: { '01ABC': '| Cost |' } } });

    expect(progress.details.map((entry) => entry.what)).toEqual(['taking out the pictures', 'saving picture 1/2', 'saving picture 2/2']);
  });

  it('a deck says it is rendering the slides, which is the wait a reader is actually in', async () => {
    const { progress } = await run({ name: 'Roadmap.pptx', path: 'Roadmap.pptx' });

    expect(progress.details.map((entry) => entry.what)).toContain('rendering the slides');
  });

  it('a scan says it is reading the pages, which is a wait of its own', async () => {
    const { progress } = await run({ name: 'Scan.pdf', path: 'Scan.pdf' }, { reader: { markdown: { '01ABC': '' } } });

    expect(progress.details.map((entry) => entry.what)).toContain('reading the pages');
  });
});

describe('keeping the pictures a document embeds', () => {
  const MEDIA = 'kb/Espace Contoso/Documents/Projets/Contrat.docx.media/image-01.png';
  const DOCUMENT = 'kb/Espace Contoso/Documents/Projets/Contrat.docx.md';
  // The library gives each picture of a Word document in its place in the text, as base64.
  const ONE_PICTURE = 'Body ![](data:image/png;base64,AQID) here.';
  // Excel gives no place for its pictures, so a workbook is still asked for them apart.
  const WORKBOOK = { name: 'Budget.xlsx', path: 'Projets/Budget.xlsx' };

  it('a document holding pictures keeps them beside its markdown, so a diagram is not lost to a placeholder', async () => {
    const { outcome, files } = await run({}, { reader: { markdown: { '01ABC': ONE_PICTURE } } });

    expect(files.binary.get(MEDIA)).toEqual(new Uint8Array([1, 2, 3]));
    expect(outcome.kind === 'converted' && outcome.outputs).toEqual(['kb/Espace Contoso/Documents/Projets/Contrat.docx', DOCUMENT, MEDIA]);
  });

  // Each picture takes its number, in the order of the text, and the extension of its type.
  it('the pictures of a document are numbered in the order they came, each keeping its own extension', async () => {
    const markdown = ['![](data:image/png;base64,AQ==)', '![](data:image/jpeg;base64,Ag==)', '![](data:null;base64,Aw==)'].join('\n\n');
    const { outcome } = await run({}, { reader: { markdown: { '01ABC': markdown } } });
    const media = 'kb/Espace Contoso/Documents/Projets/Contrat.docx.media';

    expect(outcome.kind === 'converted' && outcome.outputs).toEqual([
      'kb/Espace Contoso/Documents/Projets/Contrat.docx',
      DOCUMENT,
      `${media}/image-01.png`,
      `${media}/image-02.jpeg`,
      `${media}/image-03`,
    ]);
  });

  // Pinned whole: a reader finds each picture where the document showed it, and nothing after the text.
  it('each picture is a link where it stood, and the document has no section after its text', async () => {
    const markdown = '| Site | ![Org chart](data:image/png;base64,AQ==) |\n\nThen ![](data:image/png;base64,Ag==).';
    const { files } = await run({}, { reader: { markdown: { '01ABC': markdown } } });
    const body = '| Site | ![Org chart](./Contrat.docx.media/image-01.png) |\n\nThen ![image-02.png](./Contrat.docx.media/image-02.png).';

    expect(files.written.get(DOCUMENT)).toEndWith(`---\n\n${body}\n`);
  });

  it('a document with a hundred pictures or more numbers them wide enough to sort as numbers', async () => {
    const markdown = Array.from({ length: 100 }, (_, at) => `![](data:image/png;base64,${new Uint8Array([at]).toBase64()})`).join('\n');
    const { outcome } = await run({}, { reader: { markdown: { '01ABC': markdown } } });
    const outputs = outcome.kind === 'converted' ? outcome.outputs : [];

    expect(outputs[2]).toEndWith('Contrat.docx.media/image-001.png');
    expect(outputs[101]).toEndWith('Contrat.docx.media/image-100.png');
  });

  it('a document holding no pictures gains no folder and no section', async () => {
    const { outcome, files } = await run({}, { reader: { markdown: { '01ABC': 'Body.' } } });

    expect(outcome.kind === 'converted' && outcome.outputs).toEqual(['kb/Espace Contoso/Documents/Projets/Contrat.docx', DOCUMENT]);
    expect(files.written.get(DOCUMENT)).not.toContain('## Images');
  });

  it('a workbook holding no pictures gains no folder and no section', async () => {
    const { outcome, files } = await run(WORKBOOK, { reader: { markdown: { '01ABC': '| Cost |' } } });
    const folder = 'kb/Espace Contoso/Documents/Projets';

    expect(outcome.kind === 'converted' && outcome.outputs).toEqual([`${folder}/Budget.xlsx`, `${folder}/Budget.xlsx.md`]);
    expect(files.written.get(`${folder}/Budget.xlsx.md`)).not.toContain('## Images');
  });

  it('a kind that cannot hold pictures is never asked for them', async () => {
    const { reader } = await run({ name: 'Notes.txt', path: 'Notes.txt' }, { reader: { markdown: { '01ABC': 'Plain.' } } });

    expect(reader.calls.some((call) => call.startsWith('images:'))).toBe(false);
  });

  it('pictures that could not be read leave the document itself intact', async () => {
    const { outcome, files } = await run(WORKBOOK, { reader: { failImages: { kind: 'permanent', message: 'no media' }, markdown: { '01ABC': 'Body.' } } });

    expect(outcome.kind).toBe('converted');
    expect(files.written.get('kb/Espace Contoso/Documents/Projets/Budget.xlsx.md')).toContain('Body.');
  });

  it('a picture nothing could be read from is still linked, with no empty caption beneath it', async () => {
    const { files } = await run({}, { reader: { markdown: { '01ABC': ONE_PICTURE } } });

    expect(files.written.get(DOCUMENT)).toEndWith('---\n\nBody ![image-01.png](./Contrat.docx.media/image-01.png) here.\n');
  });

  it('the picture of a document whose name holds a space is linked in a form that a viewer follows past the space', async () => {
    const { files } = await run({ name: 'ASN Spec.docx', path: 'Projets/ASN Spec.docx' }, { reader: { markdown: { '01ABC': ONE_PICTURE } } });

    expect(files.written.get('kb/Espace Contoso/Documents/Projets/ASN Spec.docx.md')).toContain('![image-01.png](<./ASN Spec.docx.media/image-01.png>)');
  });

  it('a picture that cannot be written stops the document rather than leaving half of it', async () => {
    const { outcome } = await run({}, { reader: { markdown: { '01ABC': ONE_PICTURE } }, files: { failByteWritesMatching: 'Contrat.docx.media' } });

    expect(outcome.kind).toBe('failed');
  });

  // The document is the point and lands without them, but the outcome says what it went without, so
  // the run that asked can try it again for the rest.
  it('a document whose pictures could not be read says what it went without', async () => {
    const { outcome } = await run(WORKBOOK, { reader: { failImages: { kind: 'transient', message: 'Graph is busy' }, markdown: { '01ABC': 'Body.' } } });

    expect(outcome).toEqual({
      kind: 'converted',
      outputs: ['kb/Espace Contoso/Documents/Projets/Budget.xlsx', 'kb/Espace Contoso/Documents/Projets/Budget.xlsx.md'],
      lost: 'the pictures could not be read: transient: Graph is busy',
    });
  });

  it('pictures that could not be read are logged and none are claimed as written', async () => {
    const { outcome, logger } = await run(WORKBOOK, { reader: { failImages: { kind: 'permanent', message: 'no media' }, markdown: { '01ABC': 'Body.' } } });

    expect(outcome.kind === 'converted' && outcome.outputs).toEqual(['kb/Espace Contoso/Documents/Projets/Budget.xlsx', 'kb/Espace Contoso/Documents/Projets/Budget.xlsx.md']);
    expect(logger.calls.some((call) => call.event === 'images.failed')).toBe(true);
  });

  // The library gives the pictures in the text only when it is asked for them, as this reader does, and a
  // placeholder for each picture when not.
  const convertAsked = async (over: Partial<DriveItem>): Promise<{ outcome: ConvertOutcome; files: FilesFake; plain: ReturnType<typeof createDriveReaderFake> }> => {
    const plain = createDriveReaderFake({ markdown: { '01ABC': 'Body [image] here.' }, images: { '01ABC': [{ path: 'word/media/image1.png', bytes: new Uint8Array([9]) }] } });
    const pictured = createDriveReaderFake({ markdown: { '01ABC': ONE_PICTURE } });
    const files = createFilesFake();
    const convert = createConvertFile({
      reader: { ...plain, markdown: async (ref, options) => (options?.pictures === true ? pictured : plain).markdown(ref) },
      files,
      clock: createClockFake(),
      logger: createLoggerFake(),
      progress: createProgressFake(),
    });
    const outcome = await convert({
      item: item(over),
      driveId: 'b!one',
      libraryRoot: 'kb/Espace Contoso/Documents',
      site: 'Espace Contoso',
      library: 'Documents',
      maxBytes: 50 * 1024 * 1024,
    });
    return { outcome, files, plain };
  };

  // Taken apart as well, each picture of a Word document would land twice.
  it('a Word document is asked for its pictures in its text, and not for them apart', async () => {
    const { outcome, files, plain } = await convertAsked({});

    expect(outcome.kind === 'converted' && outcome.outputs).toEqual(['kb/Espace Contoso/Documents/Projets/Contrat.docx', DOCUMENT, MEDIA]);
    expect(files.binary.get(MEDIA)).toEqual(new Uint8Array([1, 2, 3]));
    expect(plain.calls.some((call) => call.startsWith('images:'))).toBe(false);
  });

  // The library also gives the pictures of a web page in the text when it is asked, and these would
  // stay there as base64: only a Word document is asked.
  it('a document that is not Word is not asked for its pictures in its text', async () => {
    const { outcome, files } = await convertAsked({ name: 'Page.html', path: 'Projets/Page.html' });

    expect(outcome.kind === 'converted' && outcome.outputs).toEqual(['kb/Espace Contoso/Documents/Projets/Page.html.md']);
    expect(files.written.get('kb/Espace Contoso/Documents/Projets/Page.html.md')).toContain('Body [image] here.');
  });

  it('a macro-enabled Word document keeps its pictures in its text as well', async () => {
    const { outcome } = await run({ name: 'Macros.docm', path: 'Projets/Macros.docm' }, { reader: { markdown: { '01ABC': ONE_PICTURE } } });

    expect(outcome.kind === 'converted' && outcome.outputs).toEqual([
      'kb/Espace Contoso/Documents/Projets/Macros.docm',
      'kb/Espace Contoso/Documents/Projets/Macros.docm.md',
      'kb/Espace Contoso/Documents/Projets/Macros.docm.media/image-01.png',
    ]);
  });

  // Word keeps a pasted drawing as EMF or WMF, and a drawing is kept and linked as a photo is.
  it('a drawing a Word document holds is kept and linked where it stood', async () => {
    const media = 'kb/Espace Contoso/Documents/Projets/Contrat.docx.media';
    const markdown = 'Chart ![](data:image/x-emf;base64,AQID) and plan ![](data:image/svg+xml;base64,BAUG)';
    const { outcome, files } = await run({}, { reader: { markdown: { '01ABC': markdown } } });

    expect(outcome.kind === 'converted' && outcome.outputs).toEqual([
      'kb/Espace Contoso/Documents/Projets/Contrat.docx',
      DOCUMENT,
      `${media}/image-01.emf`,
      `${media}/image-02.svg`,
    ]);
    expect(files.written.get(DOCUMENT)).toEndWith('---\n\nChart ![image-01.emf](./Contrat.docx.media/image-01.emf) and plan ![image-02.svg](./Contrat.docx.media/image-02.svg)\n');
  });

  // A workbook's picture is named for its number and the extension of its part, which can be named by a
  // 40-character hash: copied into the name, it once made a path one character longer than Windows
  // accepts, and the document was never written.
  it('the pictures of a workbook are numbered in the order they came, each keeping the extension of its part', async () => {
    const images = {
      '01ABC': [
        { path: 'xl/media/30cd61b51f7c6391a2208eebdbb55edc3bb3c714.png', bytes: new Uint8Array([1]) },
        { path: 'xl/media/image2.JPEG', bytes: new Uint8Array([2]) },
        { path: 'xl/media/image3', bytes: new Uint8Array([3]) },
      ],
    };
    const { outcome } = await run(WORKBOOK, { reader: { images, markdown: { '01ABC': '| Cost |' } } });
    const folder = 'kb/Espace Contoso/Documents/Projets';

    expect(outcome.kind === 'converted' && outcome.outputs).toEqual([
      `${folder}/Budget.xlsx`,
      `${folder}/Budget.xlsx.md`,
      `${folder}/Budget.xlsx.media/image-01.png`,
      `${folder}/Budget.xlsx.media/image-02.jpeg`,
      `${folder}/Budget.xlsx.media/image-03`,
    ]);
  });

  it('a workbook with a hundred pictures or more numbers them wide enough to sort as numbers', async () => {
    const images = { '01ABC': Array.from({ length: 100 }, (_, at) => ({ path: `xl/media/image${at + 1}.png`, bytes: new Uint8Array([at]) })) };
    const { outcome } = await run(WORKBOOK, { reader: { images, markdown: { '01ABC': '| Cost |' } } });
    const outputs = outcome.kind === 'converted' ? outcome.outputs : [];

    expect(outputs[2]).toEndWith('Budget.xlsx.media/image-001.png');
    expect(outputs[101]).toEndWith('Budget.xlsx.media/image-100.png');
  });

  // Each picture is a bare link, with no text under it.
  it('the pictures of a workbook, which the library gives apart from its text, are listed under one heading at its end', async () => {
    const images = {
      '01ABC': [
        { path: 'xl/media/image1.png', bytes: new Uint8Array([1]) },
        { path: 'xl/media/image2.png', bytes: new Uint8Array([2]) },
      ],
    };
    const { files } = await run(WORKBOOK, { reader: { images, markdown: { '01ABC': '| Cost |' } } });

    expect(files.written.get('kb/Espace Contoso/Documents/Projets/Budget.xlsx.md')).toEndWith(
      '| Cost |\n\n## Images\n\n![image-01.png](./Budget.xlsx.media/image-01.png)\n\n![image-02.png](./Budget.xlsx.media/image-02.png)\n'
    );
  });
});
