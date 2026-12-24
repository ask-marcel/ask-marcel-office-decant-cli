import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import { renderLinkCard } from '../domain/link-card.ts';
import type { ReportEntry } from '../domain/report.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderFake, DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { CONV, LINK_BODIES, message, ROOT, THREAD_FOLDER, THREAD_ID } from '../test-helpers/thread-harness.ts';
import { createConvertAttachment } from './convert-attachment.ts';
import { createConvertFile } from './convert-file.ts';
import { createRenderThread } from './render-thread.ts';
import type { RenderedThread } from './render-thread.ts';
import { createSyncSite } from './sync-site.ts';
import { writtenBefore } from './thread-folders.ts';

const LOCKED = { kind: 'protected', message: 'pdf is password-protected' } as const;
const BUSY = { kind: 'throttled', message: 'slow down' } as const;
const NO_PICTURES = 'the pictures could not be read: throttled: slow down';
const PROTECTED_LINE = '_This PDF is protected by a password. Open the file beside this note._';
const LINKED = `kb/Mailbox/threads/${THREAD_FOLDER}/_linked`;

const item = (name: string): DriveItem => ({
  id: 'i1',
  name,
  kind: 'file',
  size: 4096,
  path: `Contracts/${name}`,
  lastModified: '2026-05-12T09:31:00Z',
  cTag: 'c1',
  webUrl: `https://contoso.sharepoint.com/sites/x/${name}`,
});

describe('a PDF of a library that a password closes', () => {
  const FOLDER = 'kb/SharePoint sites/Leads/Documents/Contracts';

  it('is kept with a note that says so, is in the state, and is no failure and not left out', async () => {
    const files = createFilesFake();
    const reader = createDriveReaderFake({ pages: [{ items: [item('Contract.pdf')], skipped: 0, deltaLink: 'c1' }], failMarkdown: LOCKED });
    const deps = { reader, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake() };
    const done = await createSyncSite({ ...deps, kbRoot: 'kb', timezone: 'UTC', convertFile: createConvertFile(deps) })({
      site: { id: 's1', name: 'Leads', webUrl: 'https://contoso.sharepoint.com/sites/x' },
      drives: [{ id: 'd1', name: 'Documents' }],
      maxBytes: 1024 * 1024,
      dryRun: false,
      concurrency: 1,
    });
    const state = files.written.get('kb/SharePoint sites/Leads/.sync-state.json') ?? '';

    expect(done.ok && done.value.summary).toMatchObject({ converted: 1, skipped: 0, failed: 0 });
    expect(files.binary.has(`${FOLDER}/Contract.pdf`)).toBe(true);
    expect(files.written.get(`${FOLDER}/Contract.pdf.md`)).toEndWith(`${PROTECTED_LINE}\n`);
    expect(files.written.get(`${FOLDER}/Contract.pdf.md`)).toContain('pdf: ./Contract.pdf');
    expect(JSON.parse(state)).toMatchObject({ drives: { d1: { items: { i1: { outputs: [`${FOLDER}/Contract.pdf`, `${FOLDER}/Contract.pdf.md`] } } } } });
    expect(reader.calls.filter((call) => call.startsWith('images'))).toStrictEqual([]);
  });
});

type Written = { readonly thread: RenderedThread; readonly files: FilesFake; readonly drive: DriveReaderFake };

// Written again the way the sync does it, from what the write before left on disk and in the state.
const linking = async (name: string, seed: DriveReaderSeed, before?: Written): Promise<Written> => {
  const files = createFilesFake({ texts: Object.fromEntries(before?.files.written ?? []) });
  const drive = createDriveReaderFake({ items: { i1: item(name) }, ...seed });
  const reader = createMailReaderFake({
    conversations: { [CONV]: [message()] },
    bodies: LINK_BODIES,
    links: { m1: [{ url: 'https://contoso.sharepoint.com/x', driveId: 'd1', itemId: 'i1', name }] },
  });
  const deps = { reader, drive, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake() };
  const record = before?.thread.record;
  const done = await createRenderThread({
    ...deps,
    sourceName: 'Mailbox',
    mailboxRoot: 'kb/Mailbox',
    timezone: 'UTC',
    convertAttachment: createConvertAttachment({ ...deps, unpackArchive: drive.localArchive, convertLocal: drive.localMarkdown }),
    convertFile: createConvertFile({ ...deps, reader: drive }),
  })({
    threadId: THREAD_ID,
    label: 'Contrat Contoso',
    conversationIds: [CONV],
    root: ROOT,
    folder: record === undefined ? '' : THREAD_FOLDER,
    ...writtenBefore(record),
    maxBytes: 1024 * 1024,
    linked: {},
    attachments: {},
  });
  if (!done.ok || done.value.kind !== 'rendered') throw new Error('the thread was not written');
  return { thread: done.value.thread, files, drive };
};

const cardOf = (done: Written, name: string): string => done.files.written.get(`${LINKED}/${name}.md`) ?? '';
const failedIn = (done: Written): ReadonlyArray<Pick<ReportEntry, 'item' | 'reason' | 'messageId'>> =>
  done.thread.filesFailed.map(({ item: name, reason, messageId }) => ({ item: name, reason, messageId }));
const versionsOf = (done: Written): Readonly<Record<string, string>> | undefined => done.thread.record.linkedVersions;

describe('a file that a mail links to', () => {
  it('is kept with a card that says that a password closes it', async () => {
    const done = await linking('Contract.pdf', { failMarkdown: LOCKED });

    expect(done.files.binary.has(`${LINKED}/Contract.pdf`)).toBe(true);
    expect(cardOf(done, 'Contract.pdf')).toContain(`Pointed at on 2026-05-12.\n\n${PROTECTED_LINE}`);
    expect(failedIn(done)).toStrictEqual([]);
    expect(done.thread.filesSkipped).toStrictEqual([]);
  });

  it('is named as failed when its pictures are refused, and its card says what is missing above its text', async () => {
    const done = await linking('Budget.xlsx', { failImages: BUSY });

    expect(failedIn(done)).toEqual([{ item: 'Budget.xlsx', reason: NO_PICTURES, messageId: 'm1' }]);
    expect(cardOf(done, 'Budget.xlsx')).toContain(`Pointed at on 2026-05-12.\n\nNot all of it was read: ${NO_PICTURES}\n\nconverted i1`);
    expect(versionsOf(done) ?? {}).toStrictEqual({});
  });

  it('is asked for again by the next write, and once its pictures came, no more', async () => {
    const pictures = { images: { i1: [{ path: 'xl/media/a.png', bytes: new Uint8Array([1]) }] } };
    const once = await linking('Budget.xlsx', { failImages: BUSY });
    const twice = await linking('Budget.xlsx', pictures, once);
    const thrice = await linking('Budget.xlsx', pictures, twice);

    expect(cardOf(twice, 'Budget.xlsx')).toContain('![image-01.png](./Budget.xlsx.media/image-01.png)');
    expect(cardOf(twice, 'Budget.xlsx')).not.toContain('Not all of it was read');
    expect(failedIn(twice)).toStrictEqual([]);
    expect(thrice.drive.calls).toEqual(['item:i1']);
  });

  it('is no failure and is not asked for again when Microsoft 365 does not render its slides', async () => {
    const seed: DriveReaderSeed = { failPdf: { kind: 'unrenderable', message: 'HTTP 406' } };
    const once = await linking('Deck.pptx', seed);
    const twice = await linking('Deck.pptx', seed, once);

    expect(failedIn(once)).toStrictEqual([]);
    expect(cardOf(once, 'Deck.pptx')).toContain('The slides of this deck could not be rendered');
    expect(cardOf(once, 'Deck.pptx')).not.toContain('Not all of it was read');
    expect(twice.drive.calls).toEqual(['item:i1']);
  });
});

describe('the card of a linked document', () => {
  const CARD = { threadId: 't1', title: 'Plan.docx', url: 'https://contoso.sharepoint.com/x', inMessage: '2026-05-12T09:31:00Z', zone: 'UTC' };

  it('gives the reason in place of a text, or above it', () => {
    expect(renderLinkCard({ ...CARD, note: 'no access' })).toEndWith('Pointed at on 2026-05-12. no access\n');
    expect(renderLinkCard(CARD)).toEndWith('Pointed at on 2026-05-12. It was not pulled into the knowledge base.\n');
    expect(renderLinkCard({ ...CARD, body: 'Terms.' })).toEndWith('Pointed at on 2026-05-12.\n\nTerms.\n');
    expect(renderLinkCard({ ...CARD, body: 'Terms.', note: 'no pictures' })).toEndWith('Pointed at on 2026-05-12.\n\nNot all of it was read: no pictures\n\nTerms.\n');
  });
});
