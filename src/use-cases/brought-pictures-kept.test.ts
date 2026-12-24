import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import { err, ok } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { CONV, LINK_BODIES, message, ROOT, THREAD_FOLDER, THREAD_ID } from '../test-helpers/thread-harness.ts';
import { createBringPictures } from './bring-pictures.ts';
import { createConvertAttachment } from './convert-attachment.ts';
import { createConvertFile } from './convert-file.ts';
import type { EmbeddedImage } from './ports/drive-reader.ts';
import { createRenderThread } from './render-thread.ts';
import type { RenderedThread } from './render-thread.ts';
import { writtenBefore } from './thread-folders.ts';

const STATE = 'kb/Mailbox/.sync-state.json';
const HERE = `kb/Mailbox/threads/${THREAD_FOLDER}`;
const PICTURE: EmbeddedImage = { path: 'xl/media/image1.png', bytes: new Uint8Array([1, 2]) };

const passOver = (files: FilesFake): ReturnType<typeof createBringPictures> =>
  createBringPictures({
    files,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
    sizeOf: async () => undefined,
    localImages: async () => ok([PICTURE]),
    localMarkdown: async () => err({ kind: 'unrenderable', message: 'no text layer' }),
  });

const ITEM: DriveItem = {
  id: 'i1',
  name: 'Costs.xlsx',
  kind: 'file',
  size: 4096,
  path: 'Costs.xlsx',
  lastModified: '2026-05-12T09:31:00Z',
  cTag: 'c1',
  webUrl: 'https://contoso.sharepoint.com/sites/x/Costs.xlsx',
};

// One mail that carries a workbook and links another, written by the thread writer itself.
const write = async (files: FilesFake, images: ReadonlyArray<EmbeddedImage>, before?: RenderedThread): Promise<RenderedThread> => {
  const drive = createDriveReaderFake({ items: { i1: ITEM }, images: { i1: images } });
  const reader = createMailReaderFake({
    conversations: { [CONV]: [message({ hasAttachments: true })] },
    bodies: LINK_BODIES,
    links: { m1: [{ url: 'https://contoso.sharepoint.com/x', driveId: 'd1', itemId: 'i1', name: 'Costs.xlsx' }] },
    attachments: { m1: [{ id: 'a1', name: 'Budget.xlsx', contentType: '', size: 10, isInline: false }] },
    attachmentImages: { a1: images },
  });
  const deps = { reader, drive, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake() };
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
    folder: before === undefined ? '' : THREAD_FOLDER,
    ...writtenBefore(before?.record),
    maxBytes: 1024 * 1024,
    linked: before?.linked ?? {},
    attachments: before?.attachments ?? {},
  });
  if (!done.ok || done.value.kind !== 'rendered') throw new Error('the thread was not written');
  return done.value.thread;
};

const parsed = (files: FilesFake): RenderedThread => {
  const state = JSON.parse(files.written.get(STATE) ?? '');
  return { record: state.threads.t1, linked: state.linked, attachments: state.attachments, filesSkipped: [], filesFailed: [] };
};

const BUDGET = `${HERE}/_attachments/Budget.xlsx`;
const COSTS = `${HERE}/_linked/Costs.xlsx`;

const recordsOf = (thread: RenderedThread): { readonly budget: unknown; readonly costs: unknown } => {
  const [budget] = Object.values(thread.attachments);
  const [costs] = Object.values(thread.linked);
  return { budget: { paths: budget?.paths, media: budget?.media }, costs: costs?.paths };
};

describe('the pictures brought to a conversation', () => {
  it('are the ones a complete write gives, and the next write of the conversation keeps them', async () => {
    const complete = createFilesFake();
    await write(complete, [PICTURE]);
    const files = createFilesFake();
    const poor = await write(files, []);
    await files.writeText(STATE, serializeMailboxState({ ...emptyMailboxState(), threads: { t1: poor.record }, linked: poor.linked, attachments: poor.attachments }));

    await passOver(files).mailbox(STATE);
    const cards = (from: FilesFake): ReadonlyArray<readonly [string, string]> =>
      [...from.written].filter(([path]) => path.endsWith('.xlsx.md')).toSorted(([left], [right]) => compareText(left, right));
    expect(cards(files)).toEqual(cards(complete));
    expect([...files.binary.keys()].toSorted(compareText)).toEqual([...complete.binary.keys()].toSorted(compareText));

    const brought = parsed(files);
    const { budget, costs } = recordsOf(brought);
    expect(budget).toEqual({ paths: [BUDGET, `${BUDGET}.md`, `${BUDGET}.media/image-01.png`], media: [`${BUDGET}.media/image-01.png`] });
    expect(costs).toEqual([COSTS, `${COSTS}.md`, `${COSTS}.media/image-01.png`]);
    const again = await write(files, [], brought);
    expect(cards(files)).toEqual(cards(complete));
    expect(files.moves).toStrictEqual([]);
    expect([...(again.record.files ?? [])].toSorted(compareText)).toEqual([...(brought.record.files ?? [])].toSorted(compareText));
  });
});

describe('a conversation of a version that recorded no files', () => {
  it('stays with no list of files, which the next write makes', async () => {
    const files = createFilesFake();
    const { record } = await write(files, []);
    await files.writeText(STATE, serializeMailboxState({ ...emptyMailboxState(), threads: { t1: { ...record, files: undefined } } }));

    await passOver(files).mailbox(STATE);

    expect(parsed(files).record).not.toHaveProperty('files');
  });
});
