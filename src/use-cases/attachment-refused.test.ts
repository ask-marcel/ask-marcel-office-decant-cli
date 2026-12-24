import { describe, expect, it } from 'bun:test';
import { DAMAGED_PDF_NOTE, SCANNED_PDF_NOTE } from '../domain/kb-document.ts';
import type { ReportEntry } from '../domain/report.ts';
import { ok } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { ATTACHMENTS_STORE, CONV, message, run, THREAD_FOLDER, THREAD_RELATIVE } from '../test-helpers/thread-harness.ts';
import type { MailReaderError } from './ports/mail-reader.ts';
import type { RenderedThread } from './render-thread.ts';
import { writeCards } from './thread-documents.ts';

type Written = Awaited<ReturnType<typeof run>>;

const BUSY: MailReaderError = { kind: 'throttled', message: 'slow down' };
const LAPSED: MailReaderError = { kind: 'auth', message: 'the sign-in ended' };
const NO_TEXT: MailReaderError = { kind: 'unrenderable', message: 'pdf has no extractable text layer' };
const DAMAGED: MailReaderError = { kind: 'unrenderable', message: 'pdf text extraction failed: Invalid PDF structure' };
const GONE: MailReaderError = { kind: 'permanent', status: 404, message: 'item not found' };
const PAGES = { att1: [{ path: 'pdf/page1/img_p0_1.png', bytes: new Uint8Array([1, 2, 3]) }] };
const TEXT_NOT_READ = 'The text of this PDF could not be read';
const NO_PICTURES = 'the pictures could not be read: throttled: slow down';
const NO_PAGES = 'the pages could not be read: throttled: slow down';

const file = (name: string): { id: string; name: string; contentType: string; size: number; isInline: boolean } => ({
  id: 'att1',
  name,
  contentType: '',
  size: 10,
  isInline: false,
});

const carrying = (name: string, over: MailReaderSeed = {}): MailReaderSeed => ({
  conversations: { [CONV]: [message({ hasAttachments: true })] },
  attachments: { m1: [file(name)] },
  ...over,
});

const refusing = (failCalls: Readonly<Record<string, MailReaderError>>): MailReaderSeed => ({ failCalls });

const threadOf = (done: Written): RenderedThread => {
  if (done.outcome?.kind !== 'rendered') throw new Error('the thread was not written');
  return done.outcome.thread;
};

// The report names a file by its thread, which is the same one in each test.
const inThread = (path: string): string => path.replace(`${THREAD_RELATIVE}: `, '');

const failedIn = (done: Written): ReadonlyArray<Pick<ReportEntry, 'path' | 'reason'>> => threadOf(done).filesFailed.map(({ path, reason }) => ({ path: inThread(path), reason }));

const cardOf = (done: Written, name: string): string => done.files.written.get(`${ATTACHMENTS_STORE}/${name}.md`) ?? '';

const asks = (done: Written, call: string): number => done.reader.calls.filter((made) => made.startsWith(call)).length;

// Written again the way the sync does it, from what the write before left on disk and in the state.
const again = async (before: Written, reader: MailReaderSeed, attachments = threadOf(before).attachments, drive: DriveReaderSeed = {}): Promise<Written> => {
  const thread = threadOf(before);
  return run({
    reader,
    drive,
    folder: THREAD_FOLDER,
    file: THREAD_RELATIVE,
    attachments,
    names: thread.record.names,
    held: thread.record.files,
    files: { texts: Object.fromEntries(before.files.written) },
  });
};

describe('a PDF attached to a mail, its text refused', () => {
  for (const error of [BUSY, LAPSED, GONE]) {
    it(`is named as failed when the cause is ${error.kind}, and its card does not say that it has no text`, async () => {
      const done = await run({ reader: carrying('Contract.pdf', refusing({ attachmentMarkdown: error })) });
      const card = cardOf(done, 'Contract.pdf');

      expect(failedIn(done)).toEqual([{ path: 'Contract.pdf', reason: `the text could not be read: ${error.kind}: ${error.message}` }]);
      expect(card).toContain(TEXT_NOT_READ);
      expect(card).toContain(`Not all of it was read: the text could not be read: ${error.kind}: ${error.message}`);
      expect(card).not.toContain('carries no text layer');
    });
  }

  it('keeps the PDF itself, linked from its card, and does not ask for its pages', async () => {
    const done = await run({ reader: carrying('Contract.pdf', refusing({ attachmentMarkdown: BUSY })) });

    expect(done.files.binary.has(`${ATTACHMENTS_STORE}/Contract.pdf`)).toBe(true);
    expect(cardOf(done, 'Contract.pdf')).toContain('The file is [Contract.pdf](Contract.pdf).');
    expect(asks(done, 'attachmentImages')).toBe(0);
  });

  it('has its text in the card after the next write, and is a failure no more', async () => {
    const once = await run({ reader: carrying('Contract.pdf', refusing({ attachmentMarkdown: BUSY })) });
    const twice = await again(once, carrying('Contract.pdf'));

    expect(cardOf(twice, 'Contract.pdf')).toContain('converted att1');
    expect(cardOf(twice, 'Contract.pdf')).not.toContain('could not be read');
    expect(failedIn(twice)).toStrictEqual([]);
    expect(threadOf(twice).record.files).toEqual(threadOf(once).record.files);
  });

  it('is not asked for again once its text came', async () => {
    const once = await run({ reader: carrying('Contract.pdf', refusing({ attachmentMarkdown: BUSY })) });
    const thrice = await again(await again(once, carrying('Contract.pdf')), carrying('Contract.pdf'));

    expect(asks(thrice, 'attachmentMarkdown')).toBe(0);
    expect(cardOf(thrice, 'Contract.pdf')).toContain('converted att1');
  });
});

describe('a PDF attached to a mail that a password closes', () => {
  const locked = carrying('Contract.pdf', refusing({ attachmentMarkdown: { kind: 'protected', message: 'pdf is password-protected' } }));

  it('is kept beside its card, which says that a password closes it, and is no failure and not left out', async () => {
    const done = await run({ reader: locked });
    const card = cardOf(done, 'Contract.pdf');

    expect(done.files.binary.has(`${ATTACHMENTS_STORE}/Contract.pdf`)).toBe(true);
    expect(card).toContain('The file is [Contract.pdf](Contract.pdf).\n\n_This PDF is protected by a password. Open the file beside this note._');
    expect(card).not.toContain('carries no text layer');
    expect(card).not.toContain('Not all of it was read');
    expect(failedIn(done)).toStrictEqual([]);
    expect(threadOf(done).filesSkipped).toStrictEqual([]);
  });

  it('is not asked for its text or its pages again by a later write', async () => {
    const once = await run({ reader: locked });
    const twice = await again(once, locked);

    expect(asks(once, 'attachmentImages')).toBe(0);
    expect(asks(twice, 'attachmentMarkdown')).toBe(0);
    expect(twice.drive.calls).toStrictEqual([]);
    expect(cardOf(twice, 'Contract.pdf')).toContain('protected by a password');
  });
});

describe('a PDF whose card of an older version says that it has no text', () => {
  const older = async (): Promise<Written> => run({ reader: carrying('Contract.pdf', refusing({ attachmentMarkdown: NO_TEXT })) });

  it('gets the true sentence at the next write when a password closes it, and keeps its file', async () => {
    const before = await older();
    const after = await again(before, carrying('Contract.pdf'), undefined, { failWith: { kind: 'protected', message: 'pdf is password-protected' } });

    expect(cardOf(before, 'Contract.pdf')).toContain(SCANNED_PDF_NOTE);
    expect(cardOf(after, 'Contract.pdf')).toEndWith('\n\n_This PDF is protected by a password. Open the file beside this note._\n');
    expect(cardOf(after, 'Contract.pdf')).not.toContain('carries no text layer');
    expect(after.drive.calls).toEqual([`localMarkdown:${ATTACHMENTS_STORE}/Contract.pdf`]);
    expect(asks(after, 'attachmentMarkdown')).toBe(0);
    expect(threadOf(after).record.files).toEqual(threadOf(before).record.files);
    expect(failedIn(after)).toStrictEqual([]);
  });

  it('keeps its sentence when it is a scan, or when the file on the disk cannot be read', async () => {
    const before = await older();

    for (const kind of ['unrenderable', 'transient'] as const) {
      const after = await again(before, carrying('Contract.pdf'), undefined, { failWith: { kind, message: 'no text layer' } });
      expect(cardOf(after, 'Contract.pdf')).toContain(SCANNED_PDF_NOTE);
    }
  });

  it('gets its text at the next write when the file on the disk has one, and is read no more then', async () => {
    const before = await older();
    const after = await again(before, carrying('Contract.pdf'));

    expect(cardOf(after, 'Contract.pdf')).toEndWith(`The file is [Contract.pdf](Contract.pdf).\n\nconverted ${ATTACHMENTS_STORE}/Contract.pdf\n`);
    expect(asks(after, 'attachmentMarkdown')).toBe(0);
    expect((await again(after, carrying('Contract.pdf'))).drive.calls).toStrictEqual([]);
  });

  it('keeps its sentence when the file on the disk gives a text with nothing in it', async () => {
    const before = await older();
    const files = createFilesFake({ texts: Object.fromEntries(before.files.written) });
    const attachment = { ...file('Contract.pdf'), kind: 'file' as const, contentId: '' };
    const raw = `${ATTACHMENTS_STORE}/Contract.pdf`;
    await writeCards(
      { files, drive: { localMarkdown: async () => ok(' \n') }, logger: createLoggerFake(), timezone: 'UTC' },
      { threadId: 't1', here: `kb/Mailbox/threads/${THREAD_FOLDER}`, folder: ATTACHMENTS_STORE },
      [{ message: message({ hasAttachments: true }), body: '' }],
      { m1: [{ attachment, asName: 'Contract.pdf', paths: [raw, `${raw}.md`], primary: `${raw}.md` }] }
    );

    expect(files.written.get(`${raw}.md`)).toContain(SCANNED_PDF_NOTE);
  });

  it('says that the file is damaged when the PDF on the disk cannot be read', async () => {
    const after = await again(await older(), carrying('Contract.pdf'), undefined, { failWith: { kind: 'unrenderable', message: DAMAGED.message } });

    expect(cardOf(after, 'Contract.pdf')).toContain(`${DAMAGED_PDF_NOTE}\n`);
    expect(cardOf(after, 'Contract.pdf')).not.toContain('no text layer');
  });

  it('is not read from the disk by the write that converts it', async () => {
    expect((await older()).drive.calls).toStrictEqual([]);
  });

  it('is not read from the disk when its card has text', async () => {
    const text = await run({ reader: carrying('Contract.pdf') });

    expect((await again(text, carrying('Contract.pdf'))).drive.calls).toStrictEqual([]);
  });

  it('gets its text above its pages, when the card has pages and the file on the disk has a text', async () => {
    const pages = carrying('Scan.pdf', { ...refusing({ attachmentMarkdown: NO_TEXT }), attachmentImages: PAGES });
    const before = await run({ reader: pages });
    const after = await again(before, pages);

    expect(cardOf(after, 'Scan.pdf')).toEndWith(
      `The file is [Scan.pdf](Scan.pdf).\n\nconverted ${ATTACHMENTS_STORE}/Scan.pdf\n\n## Images\n\n![image-01.png](./Scan.pdf.media/image-01.png)\n`
    );
    expect(threadOf(after).record.files).toEqual(threadOf(before).record.files);
    expect((await again(after, pages)).drive.calls).toStrictEqual([]);
  });

  it('keeps its sentence and its pages when the file on the disk is a scan, or cannot be opened', async () => {
    const pages = carrying('Scan.pdf', { ...refusing({ attachmentMarkdown: NO_TEXT }), attachmentImages: PAGES });
    const before = await run({ reader: pages });

    for (const kind of ['unrenderable', 'protected'] as const) {
      const after = await again(before, pages, undefined, { failWith: { kind, message: 'no text layer' } });
      expect(cardOf(after, 'Scan.pdf')).toContain(`${SCANNED_PDF_NOTE}\n\n## Images\n\n![image-01.png]`);
    }
  });
});

describe('a PDF attached to a mail that really has no text', () => {
  it('keeps its sentence and is no failure, when the source says that it has no text layer', async () => {
    const done = await run({ reader: carrying('Scan.pdf', { ...refusing({ attachmentMarkdown: NO_TEXT }), attachmentImages: PAGES }) });

    expect(cardOf(done, 'Scan.pdf')).toContain(SCANNED_PDF_NOTE);
    expect(cardOf(done, 'Scan.pdf')).toContain('![image-01.png](./Scan.pdf.media/image-01.png)');
    expect(cardOf(done, 'Scan.pdf')).not.toContain('Not all of it was read');
    expect(failedIn(done)).toStrictEqual([]);
  });

  it('keeps its sentence, says that its pages are missing, and is named, when its pages are refused', async () => {
    const done = await run({ reader: carrying('Scan.pdf', refusing({ attachmentMarkdown: NO_TEXT, attachmentImages: BUSY })) });

    expect(cardOf(done, 'Scan.pdf')).toContain(`Not all of it was read: ${NO_PAGES}\n\n${SCANNED_PDF_NOTE}`);
    expect(failedIn(done)).toEqual([{ path: 'Scan.pdf', reason: NO_PAGES }]);
  });

  it('has its pages in the card after the next write', async () => {
    const once = await run({ reader: carrying('Scan.pdf', refusing({ attachmentMarkdown: NO_TEXT, attachmentImages: BUSY })) });
    const twice = await again(once, carrying('Scan.pdf', { ...refusing({ attachmentMarkdown: NO_TEXT }), attachmentImages: PAGES }));

    expect(cardOf(twice, 'Scan.pdf')).toContain('![image-01.png](./Scan.pdf.media/image-01.png)');
    expect(cardOf(twice, 'Scan.pdf')).not.toContain('Not all of it was read');
    expect(failedIn(twice)).toStrictEqual([]);
  });
});

describe('a damaged PDF attached to a mail', () => {
  const skippedIn = (done: Written): ReadonlyArray<ReportEntry> => threadOf(done).filesSkipped.map(({ item, reason }) => ({ path: item ?? '', reason }));
  const PAGES_FAILED: MailReaderError = { kind: 'permanent', status: 500, message: 'pdf image extraction failed: Invalid PDF structure' };

  it('is kept, says so in its card, is named one time, and is not asked for again', async () => {
    const once = await run({ reader: carrying('Broken.pdf', refusing({ attachmentMarkdown: DAMAGED, attachmentImages: PAGES_FAILED })) });
    const twice = await again(once, carrying('Broken.pdf'));

    expect(cardOf(once, 'Broken.pdf')).toContain(DAMAGED_PDF_NOTE);
    expect(cardOf(once, 'Broken.pdf')).not.toContain('Not all of it was read');
    expect(once.files.binary.has(`${ATTACHMENTS_STORE}/Broken.pdf`)).toBe(true);
    expect(skippedIn(once)).toEqual([{ path: 'Broken.pdf', reason: 'the PDF seems to be damaged: it was kept, and nothing could be read out of it' }]);
    expect(failedIn(once)).toStrictEqual([]);
    expect(asks(twice, 'attachmentMarkdown')).toBe(0);
    expect(skippedIn(twice)).toStrictEqual([]);
  });

  it('shows its pages when they can be read, and asks again when they are refused for the moment', async () => {
    const shown = await run({ reader: carrying('Broken.pdf', { ...refusing({ attachmentMarkdown: DAMAGED }), attachmentImages: PAGES }) });
    const busy = await run({ reader: carrying('Broken.pdf', refusing({ attachmentMarkdown: DAMAGED, attachmentImages: BUSY })) });

    expect(cardOf(shown, 'Broken.pdf')).toContain(`${DAMAGED_PDF_NOTE}\n\n## Images`);
    expect(skippedIn(shown)).toStrictEqual([]);
    expect(failedIn(busy)).toEqual([{ path: 'Broken.pdf', reason: NO_PAGES }]);
  });
});

describe('an attached document whose pictures are refused', () => {
  for (const name of ['Plan.docx', 'Budget.xlsx']) {
    it(`${name}: keeps its text, says what is missing above it, and is named`, async () => {
      const done = await run({ reader: carrying(name, refusing({ attachmentImages: BUSY })) });

      expect(cardOf(done, name)).toContain(`Not all of it was read: ${NO_PICTURES}\n\nconverted att1`);
      expect(failedIn(done)).toEqual([{ path: name, reason: NO_PICTURES }]);
    });

    it(`${name}: has its pictures after the next write, under the same name`, async () => {
      const once = await run({ reader: carrying(name, refusing({ attachmentImages: BUSY })) });
      const twice = await again(once, carrying(name, { attachmentImages: PAGES }));

      expect(cardOf(twice, name)).toContain(`![image-01.png](./${name}.media/image-01.png)`);
      expect(cardOf(twice, name)).not.toContain('Not all of it was read');
      expect(failedIn(twice)).toStrictEqual([]);
      expect(threadOf(twice).record.names).toEqual(threadOf(once).record.names);
    });
  }

  it('is named again for as long as they are refused, and keeps its text', async () => {
    const once = await run({ reader: carrying('Plan.docx', refusing({ attachmentImages: BUSY })) });
    const twice = await again(once, carrying('Plan.docx', refusing({ attachmentImages: BUSY })));

    expect(failedIn(twice)).toEqual([{ path: 'Plan.docx', reason: NO_PICTURES }]);
    expect(cardOf(twice, 'Plan.docx')).toBe(cardOf(once, 'Plan.docx'));
  });

  // The text was there and only the pictures were missing: a later refusal of the text takes nothing.
  for (const call of ['attachmentMarkdown', 'attachmentBytes']) {
    it(`keeps its text and its files when the next try is refused at ${call}`, async () => {
      const once = await run({ reader: carrying('Plan.docx', refusing({ attachmentImages: BUSY })) });
      const twice = await again(once, carrying('Plan.docx', refusing({ [call]: GONE })));
      const thrice = await again(twice, carrying('Plan.docx', { attachmentImages: PAGES }));

      expect(failedIn(twice)).toEqual([{ path: 'Plan.docx', reason: 'permanent: item not found' }]);
      expect(cardOf(twice, 'Plan.docx')).toBe(cardOf(once, 'Plan.docx'));
      expect(threadOf(twice).record.files).toEqual(threadOf(once).record.files);
      expect(cardOf(thrice, 'Plan.docx')).toContain('![image-01.png](./Plan.docx.media/image-01.png)');
    });
  }

  // The state keeps a content one time, under the first thread that has it, so another thread that
  // carried the same file converts it at each write.
  it('keeps the text it has in a thread whose record of it another thread holds, when it is refused whole', async () => {
    const once = await run({ reader: carrying('Plan.docx') });
    const twice = await again(once, carrying('Plan.docx', refusing({ attachmentMarkdown: BUSY })), {});

    expect(failedIn(twice)).toEqual([{ path: 'Plan.docx', reason: 'throttled: slow down' }]);
    expect(cardOf(twice, 'Plan.docx')).toBe(cardOf(once, 'Plan.docx'));
    expect(threadOf(twice).unread).toEqual([`${ATTACHMENTS_STORE}/Plan.docx`]);
  });

  // The same case, with only a part refused: the reading that lacks it does not take its place.
  const PARTS: ReadonlyArray<readonly [string, MailReaderSeed, MailReaderSeed, string]> = [
    ['Contract.pdf', {}, refusing({ attachmentMarkdown: BUSY }), 'the text could not be read: throttled: slow down'],
    ['Contract.pdf', {}, refusing({ attachmentMarkdown: GONE }), 'the text could not be read: permanent: item not found'],
    ['Scan.pdf', { ...refusing({ attachmentMarkdown: NO_TEXT }), attachmentImages: PAGES }, refusing({ attachmentMarkdown: NO_TEXT, attachmentImages: BUSY }), NO_PAGES],
    ['Plan.docx', { attachmentImages: PAGES }, refusing({ attachmentImages: BUSY }), NO_PICTURES],
    ['Budget.xlsx', { attachmentImages: PAGES }, refusing({ attachmentImages: BUSY }), NO_PICTURES],
  ];
  for (const [name, whole, refused, reason] of PARTS) {
    it(`${name}: keeps its card and its files in a thread whose record of it another thread holds, when only this is refused: ${reason}`, async () => {
      const once = await run({ reader: carrying(name, whole) });
      const twice = await again(once, carrying(name, refused), {});

      expect(failedIn(twice)).toEqual([{ path: name, reason }]);
      expect(cardOf(twice, name)).toBe(cardOf(once, name));
      expect(threadOf(twice).unread).toEqual([`${ATTACHMENTS_STORE}/${name}`]);
    });
  }

  it('has the whole reading in its card when nothing is refused', async () => {
    const once = await run({ reader: carrying('Plan.docx') });
    const twice = await again(once, carrying('Plan.docx', { attachmentImages: PAGES }), {});

    expect(cardOf(twice, 'Plan.docx')).toContain('![image-01.png](./Plan.docx.media/image-01.png)');
    expect(failedIn(twice)).toStrictEqual([]);
  });

  // With no name on record nothing says that the card is of this file.
  it('has what came in its card when the thread has no record that it held the file', async () => {
    const once = await run({ reader: carrying('Plan.docx', { attachmentTexts: { att1: 'Older.' } }) });
    const twice = await run({ reader: carrying('Plan.docx', refusing({ attachmentImages: BUSY })), files: { texts: Object.fromEntries(once.files.written) } });

    expect(cardOf(twice, 'Plan.docx')).toContain(`Not all of it was read: ${NO_PICTURES}\n\nconverted att1`);
  });

  it('gets the text of a file that did not come before, with the word that its pictures are missing', async () => {
    const once = await run({ reader: carrying('Plan.docx', refusing({ attachmentMarkdown: BUSY })) });
    const twice = await again(once, carrying('Plan.docx', refusing({ attachmentImages: BUSY })));

    expect(cardOf(twice, 'Plan.docx')).toContain(`Not all of it was read: ${NO_PICTURES}\n\nconverted att1`);
  });

  it('is asked for and named one time in a write, however many messages carried it', async () => {
    const reader: MailReaderSeed = {
      conversations: { [CONV]: [message({ hasAttachments: true }), message({ id: 'm2', hasAttachments: true, received: '2026-05-13T09:31:00Z' })] },
      attachments: { m1: [file('Plan.docx')], m2: [file('Plan.docx')] },
      ...refusing({ attachmentImages: BUSY }),
    };
    const once = await run({ reader });
    const twice = await again(once, reader);

    for (const done of [once, twice]) {
      expect(asks(done, 'attachmentMarkdown')).toBe(1);
      expect(failedIn(done)).toEqual([{ path: 'Plan.docx', reason: NO_PICTURES }]);
      expect(done.files.written.get(`kb/Mailbox/${THREAD_RELATIVE}`)?.split(NO_PICTURES)).toHaveLength(3);
    }
  });
});
