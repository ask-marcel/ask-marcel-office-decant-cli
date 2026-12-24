import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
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
import type { SourceRun } from './sync-site.ts';
import { writtenBefore } from './thread-folders.ts';

const LOCKED: DriveReaderSeed = { failMarkdown: { kind: 'protected', message: 'pdf is password-protected' } };
const DAMAGED: DriveReaderSeed = {
  failMarkdown: { kind: 'unrenderable', message: 'pdf text extraction failed: Invalid PDF structure' },
  failImages: { kind: 'permanent', status: 500, message: 'the file arrived, but it could not be converted: pdf image extraction failed: Invalid PDF structure' },
};
const DAMAGED_REASON = 'the PDF seems to be damaged: it was kept, and nothing could be read out of it';
const LOCKED_REASON = 'locked with a password, so nothing could be read from it';
const TO = 'Its earlier version is in _archive/2026-07-23/.';

const item = (cTag: string, over: Partial<DriveItem> = {}): DriveItem => ({
  id: 'i1',
  name: 'Contract.pdf',
  kind: 'file',
  size: 4096,
  path: 'Contract.pdf',
  lastModified: '2026-05-12T09:31:00Z',
  cTag,
  webUrl: 'https://contoso.sharepoint.com/sites/x/Contract.pdf',
  ...over,
});

const NOTE = 'kb/SharePoint sites/Leads/Documents/Contract.pdf.md';

const library = async (files: FilesFake, cTag: string | undefined, seed: DriveReaderSeed = {}): Promise<{ readonly run: SourceRun; readonly drive: DriveReaderFake }> => {
  const drive = createDriveReaderFake({ pages: [{ items: cTag === undefined ? [] : [item(cTag)], skipped: 0, deltaLink: 'next' }], ...seed });
  const deps = { reader: drive, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake() };
  const done = await createSyncSite({ ...deps, kbRoot: 'kb', timezone: 'UTC', convertFile: createConvertFile(deps) })({
    site: { id: 's1', name: 'Leads', webUrl: '' },
    drives: [{ id: 'd1', name: 'Documents' }],
    maxBytes: 1024 * 1024,
    dryRun: false,
    concurrency: 1,
  });
  if (!done.ok) throw new Error(done.error.message);
  return { run: done.value, drive };
};

const skippedOf = (run: SourceRun): unknown => run.notes?.skipped;

describe('a PDF of a library whose new version nobody can read', () => {
  it.each([
    ['a password closes it', LOCKED, LOCKED_REASON, 'protected by a password'],
    ['it is damaged', DAMAGED, DAMAGED_REASON, 'seems to be damaged'],
  ])('keeps the earlier version in the archive, and the report says where, when %s', async (_, seed, reason, said) => {
    const files = createFilesFake();
    await library(files, 'c1');
    const { run } = await library(files, 'c2', seed);

    expect(skippedOf(run)).toEqual([{ path: 'Contract.pdf', reason: `${reason}. ${TO}` }]);
    expect(run.summary).toMatchObject({ converted: 1, skipped: 1, failed: 0 });
    expect(files.written.get(NOTE)).toContain(said);
    expect(files.written.get(NOTE)).not.toContain('no text layer');
    expect(files.written.get(`kb/_archive/2026-07-23/${NOTE.slice(3)}`)).toContain('converted i1');
  });

  it('is named one time when it is damaged from the start, is not asked for again, and gets its text when somebody changes it', async () => {
    const files = createFilesFake();
    const first = await library(files, 'c1', DAMAGED);
    const second = await library(files, undefined, DAMAGED);
    const repaired = await library(files, 'c2');

    expect(skippedOf(first.run)).toEqual([{ path: 'Contract.pdf', reason: DAMAGED_REASON }]);
    expect(second.drive.calls.filter((call) => call.endsWith(':i1'))).toStrictEqual([]);
    expect(skippedOf(second.run)).toStrictEqual([]);
    expect(repaired.run.summary).toMatchObject({ converted: 1, failed: 0 });
    expect(files.written.get(NOTE)).toContain('converted i1');
  });

  it('is asked for again when the pages were refused for the moment', async () => {
    const { run } = await library(createFilesFake(), 'c1', { ...DAMAGED, failImages: { kind: 'transient', message: 'timeout' } });

    expect(run.summary).toMatchObject({ converted: 1, failed: 1 });
  });

  it('shows its pages when they can be read', async () => {
    const files = createFilesFake();
    const { run } = await library(files, 'c1', { failMarkdown: DAMAGED.failMarkdown, images: { i1: [{ path: 'page1.png', bytes: new Uint8Array([1]) }] } });

    expect(files.written.get(NOTE)).toContain('seems to be damaged');
    expect(files.written.get(NOTE)).toContain('![image-01.png](./Contract.pdf.media/image-01.png)');
    expect(skippedOf(run)).toStrictEqual([]);
  });
});

const HERE = `kb/Mailbox/threads/${THREAD_FOLDER}`;
const CARD = `${HERE}/_linked/Contract.pdf.md`;
const ASIDE = `kb/_archive/2026-07-23/${CARD.slice(3)}`;

// The thread written again for an answer, from what the write before left on the disk and in the state.
const linked = async (
  files: FilesFake,
  current: DriveItem,
  seed: DriveReaderSeed = {},
  before?: RenderedThread
): Promise<{ readonly thread: RenderedThread; readonly drive: DriveReaderFake }> => {
  const drive = createDriveReaderFake({ items: { i1: current }, ...seed });
  const reader = createMailReaderFake({
    conversations: { [CONV]: [message()] },
    bodies: LINK_BODIES,
    links: { m1: [{ url: 'https://contoso.sharepoint.com/x', driveId: 'd1', itemId: 'i1', name: current.name }] },
  });
  const deps = { reader, drive, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake() };
  const done = await createRenderThread({
    ...deps,
    sourceName: 'Mailbox',
    mailboxRoot: 'kb/Mailbox',
    kbRoot: 'kb',
    timezone: 'UTC',
    convertAttachment: createConvertAttachment({ ...deps, unpackArchive: drive.localArchive, convertLocal: drive.localMarkdown }),
    convertFile: createConvertFile({ ...deps, reader: drive }),
  })({
    threadId: THREAD_ID,
    label: 'Contrat Contoso',
    conversationIds: [CONV],
    root: ROOT,
    folder: before === undefined ? '' : THREAD_FOLDER,
    ...writtenBefore(before?.record),
    maxBytes: 1024 * 1024,
    linked: {},
    attachments: {},
  });
  if (!done.ok || done.value.kind !== 'rendered') throw new Error('the thread was not written');
  return { thread: done.value.thread, drive };
};

const reasonsOf = (entries: ReadonlyArray<{ readonly reason: string }>): ReadonlyArray<string> => entries.map((entry) => entry.reason);

describe('a linked PDF whose new version nobody can read', () => {
  it.each([
    ['a password closes it', item('c2'), LOCKED, LOCKED_REASON],
    ['it is damaged', item('c2'), DAMAGED, DAMAGED_REASON],
    ['it is too large now', item('c2', { size: 2 * 1024 * 1024 }), {}, 'larger than the 1 MB cap'],
  ])('keeps the good card and the good PDF in the archive, and the report says where, when %s', async (_, current, seed, reason) => {
    const files = createFilesFake();
    const good = await linked(files, item('c1'));
    const pdf = files.binary.get(CARD.slice(0, -3));
    const { thread } = await linked(files, current, seed, good.thread);

    expect(thread.filesSkipped).toHaveLength(1);
    expect(thread.filesSkipped[0]?.reason).toContain(reason);
    expect(thread.filesSkipped[0]?.reason).toEndWith(TO);
    expect(files.written.get(ASIDE)).toContain('converted i1');
    expect(files.binary.get(ASIDE.slice(0, -3))).toEqual(pdf);
    expect(files.written.get(CARD)).not.toContain('converted i1');
  });

  const book = (cTag: string, over: Partial<DriveItem> = {}): DriveItem => item(cTag, { name: 'Costs.xlsx', path: 'Costs.xlsx', ...over });
  const REFUSED: DriveReaderSeed = { failImages: { kind: 'permanent', status: 403, message: 'accessDenied' } };
  const BUSY: DriveReaderSeed = { failImages: { kind: 'transient', message: 'busy' } };

  it.each([
    ['its pictures were refused, and a password closes its next version', [[book('c1'), REFUSED]], book('c2'), LOCKED],
    ['its pictures were busy, and it is too large now', [[book('c1'), BUSY]], book('c2', { size: 2 * 1024 * 1024 }), {}],
    [
      'its pictures were refused in its second version, and a password closes it',
      [
        [book('c1'), {}],
        [book('c2'), REFUSED],
      ],
      book('c3'),
      LOCKED,
    ],
  ] as const)('keeps a text that has no pictures in the archive too, when %s', async (_, earlier, current, seed) => {
    const files = createFilesFake();
    let good: RenderedThread | undefined;
    for (const [version, refusal] of earlier) good = (await linked(files, version, refusal, good)).thread;
    const { thread } = await linked(files, current, seed, good);
    const cards = [...files.written].filter(([path]) => path.endsWith('/_linked/Contract.pdf.md') || path.endsWith('/_linked/Costs.xlsx.md'));

    expect(good?.filesFailed).toHaveLength(1);
    expect(thread.filesSkipped[0]?.reason).toEndWith(TO);
    expect(cards.filter(([path, text]) => path.startsWith('kb/_archive/') && text.includes('converted i1'))).toHaveLength(1);
    expect(cards.filter(([path, text]) => !path.startsWith('kb/_archive/') && text.includes('converted i1'))).toStrictEqual([]);
  });

  it('keeps a text that has no pictures in the archive when its card cannot be read for the moment', async () => {
    const files = createFilesFake();
    const good = await linked(files, book('c1'), REFUSED);
    const readText: FilesFake['readText'] = async (path) =>
      path.endsWith('/_linked/Costs.xlsx.md') ? { ok: false, error: { kind: 'read-failed', path, message: 'EBUSY' } } : files.readText(path);
    await linked({ ...files, readText }, book('c2'), LOCKED, good.thread);

    expect(files.written.get(ASIDE.replace('Contract.pdf', 'Costs.xlsx'))).toContain('converted i1');
  });

  it('puts nothing aside when a text that has no pictures has no card on the disk any more', async () => {
    const files = createFilesFake();
    const good = await linked(files, book('c1'), REFUSED);
    files.written.delete(CARD.replace('Contract.pdf', 'Costs.xlsx'));
    const { thread } = await linked(files, book('c2'), LOCKED, good.thread);

    expect(thread.filesSkipped).toHaveLength(1);
    expect(thread.filesSkipped[0]?.reason).not.toContain('_archive');
    expect(files.moves).toStrictEqual([]);
  });

  it('keeps a PDF that came whole in the archive, also when its text could not be put on its card', async () => {
    const files = createFilesFake();
    const readText: FilesFake['readText'] = async (path) => (path === CARD ? { ok: false, error: { kind: 'read-failed', path, message: 'EBUSY' } } : files.readText(path));
    const good = await linked({ ...files, readText }, item('c1'));
    const pdf = files.binary.get(CARD.slice(0, -3));
    const { thread } = await linked(files, item('c2'), LOCKED, good.thread);

    expect(pdf).toBeDefined();
    expect(reasonsOf(thread.filesSkipped)).toEqual([`${LOCKED_REASON}. ${TO}`]);
    expect(files.binary.get(ASIDE.slice(0, -3))).toEqual(pdf);
  });

  it('is put aside one time, not at each later answer', async () => {
    const files = createFilesFake();
    const large = item('c2', { size: 2 * 1024 * 1024 });
    const good = await linked(files, item('c1'));
    const first = await linked(files, large, {}, good.thread);
    const moves = files.moves.length;
    const second = await linked(files, large, {}, first.thread);

    expect(moves).toBeGreaterThan(0);
    expect(files.moves).toHaveLength(moves);
    expect(reasonsOf(second.thread.filesSkipped)).toEqual(['larger than the 1 MB cap']);
  });

  it('keeps its good card and its good PDF where they are when the archive cannot take them', async () => {
    const files = createFilesFake();
    const good = await linked(files, item('c1'));
    const before = files.written.get(CARD);
    const stuck: FilesFake = { ...files, move: async (path) => ({ ok: false, error: { kind: 'write-failed', path, message: 'EBUSY' } }) };

    for (const [current, seed] of [
      [item('c2'), LOCKED],
      [item('c2', { size: 2 * 1024 * 1024 }), {}],
    ] as const) {
      const { thread } = await linked(stuck, current, seed, good.thread);
      expect(reasonsOf(thread.filesFailed)[0]).toStartWith('its earlier version would not move to _archive/');
      expect(files.written.get(CARD)).toBe(before);
    }
  });

  it.each([CARD, CARD.slice(0, -3)])('keeps both together where they are when the archive does not take one of them, %s', async (refused) => {
    const files = createFilesFake();
    const good = await linked(files, item('c1'));
    const before = files.written.get(CARD);
    const move: FilesFake['move'] = async (from, to) => (from === refused ? { ok: false, error: { kind: 'write-failed', path: from, message: 'EBUSY' } } : files.move(from, to));
    const { thread } = await linked({ ...files, move }, item('c2', { size: 2 * 1024 * 1024 }), {}, good.thread);

    expect(thread.filesFailed).toHaveLength(1);
    expect(files.written.get(CARD)).toBe(before);
    expect(files.binary.has(CARD.slice(0, -3))).toBe(true);
    expect([files.written.has(ASIDE), files.binary.has(ASIDE.slice(0, -3))]).toEqual([false, false]);
  });

  it('is not named in the report when a password closed it from the start: its card says it', async () => {
    const files = createFilesFake();
    const { thread } = await linked(files, item('c1'), LOCKED);

    expect([thread.filesSkipped, thread.filesFailed]).toStrictEqual([[], []]);
    expect(files.written.get(CARD)).toContain('password');
  });

  it('gets its good files back when the note of the new version cannot be written', async () => {
    const files = createFilesFake();
    const good = await linked(files, item('c1'));
    const before = files.written.get(CARD);
    const full: FilesFake = { ...files, writeBytes: async (path) => ({ ok: false, error: { kind: 'write-failed', path, message: 'disk full' } }) };
    const { thread } = await linked(full, item('c2'), LOCKED, good.thread);

    expect(thread.filesFailed).toHaveLength(1);
    expect(files.written.get(CARD)).toBe(before);
    expect(files.written.has(ASIDE)).toBe(false);
  });

  it('is named one time when it is damaged from the start, is not downloaded again, and gets its text when somebody changes it', async () => {
    const files = createFilesFake();
    const first = await linked(files, item('c1'), DAMAGED);
    const second = await linked(files, item('c1'), DAMAGED, first.thread);
    const repaired = await linked(files, item('c2'), {}, second.thread);

    expect(first.thread.filesFailed).toStrictEqual([]);
    expect(reasonsOf(first.thread.filesSkipped)).toEqual([DAMAGED_REASON]);
    expect(second.drive.calls).toEqual(['item:i1']);
    expect(second.thread.filesSkipped).toStrictEqual([]);
    expect(repaired.thread.filesFailed).toStrictEqual([]);
    expect(files.written.get(CARD)).toContain('converted i1');
  });
});
