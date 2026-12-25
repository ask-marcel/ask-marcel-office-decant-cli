import { describe, expect, it } from 'bun:test';
import type { LostPicture } from '../domain/notebook-pictures.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import { parseRefusedLinks, serializeRefusedLinks } from '../domain/refused-link.ts';
import type { RefusedLink } from '../domain/refused-link.ts';
import { ok } from '../domain/result.ts';
import { renderThreadCard } from '../domain/thread-card.ts';
import { depsOf } from '../test-helpers/ask-again-sources.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { refusingReads } from '../test-helpers/refusing-reads.ts';
import { createBringPictures } from './bring-pictures.ts';
import type { BroughtNotes } from './bring-pictures.ts';
import { createConvertAttachment } from './convert-attachment.ts';
import type { AttachmentOutcome } from './convert-attachment.ts';
import { askRefusedLinks } from './refused-links.ts';
import type { RefusedLinks } from './refused-links.ts';
import { stampIds } from './stamp-ids.ts';
import { withSteadyWrites } from './steady-files.ts';
import { createSyncNotebook } from './sync-notebook.ts';
import type { SourceRun } from './sync-site.ts';

// A file that the disk does not give now is not a file that is not there.

const steady = (files: FilesFake): FilesFake => ({ ...files, ...withSteadyWrites(files) });

describe('the list of the linked files that a source refused, when the disk does not give it', () => {
  const LIST = 'kb/Mailbox/.refused-links.json';
  const linkOf = (itemId: string): RefusedLink['link'] => ({ driveId: 'b!one', itemId });
  const OLD: RefusedLink = { where: 't1', link: linkOf('old'), days: 1, asked: '2026-09-10' };
  const look = async (files: FilesFake): Promise<{ readonly links: RefusedLinks; readonly calls: ReadonlyArray<string>; readonly events: ReadonlyArray<string> }> => {
    const [probe, logger] = [createDriveReaderFake({ failWith: { kind: 'permanent', status: 403, message: 'accessDenied' } }), createLoggerFake()];
    const notes = ['t1', 't2'].map((where) => ({ where, files: [], links: {}, versions: {} }));
    const links = await askRefusedLinks({ probe, files, clock: createClockFake('2026-09-11T08:00:00Z'), logger }, 'kb/Mailbox', notes);
    await links.note('t2', [linkOf('new')]);
    return { links, calls: probe.calls, events: logger.calls.map(({ event }) => event) };
  };
  const listOn = (files: FilesFake): ReadonlyArray<RefusedLink> => parseRefusedLinks(JSON.parse(files.written.get(LIST) ?? '{}'));

  it('is left as it is, asks for nothing, and is named in the log, also when the disk gives it later in the same run', async () => {
    const files = createFilesFake({ texts: { [LIST]: serializeRefusedLinks([OLD]) } });
    for (const most of [Infinity, 1]) {
      const { links, calls, events } = await look(steady(refusingReads(files, LIST, most)));

      expect(listOn(files)).toEqual([OLD]);
      expect([links.opened, calls]).toEqual([[], []]);
      expect(events).toEqual(['refused-links.unsaved']);
    }
  });
});

describe('a card with the whole text, when the disk does not give it', () => {
  const CARD = 'kb/f/Offer.docx.md';
  const convert = async (files: FilesFake): Promise<AttachmentOutcome> => {
    const reader = createMailReaderFake({ attachmentTexts: { a1: 'All' }, failCalls: { attachmentImages: { kind: 'transient', message: 'no answer' } } });
    const drive = createDriveReaderFake({});
    const stamp = { source: 's', site: 'Mailbox', library: 'Inbox', path: 'Offer', lastModified: '2026-05-12T09:31:00Z', syncedAt: '2026-05-13T09:31:00Z' };
    return createConvertAttachment({ reader, files, logger: createLoggerFake(), unpackArchive: drive.localArchive, convertLocal: drive.localMarkdown })({
      messageId: 'm1',
      attachment: { id: 'a1', name: 'Offer.docx', contentType: '', size: 10, isInline: false, contentId: '', kind: 'file' },
      folder: 'kb/f',
      stamp,
      maxBytes: 1000,
      held: true,
    });
  };

  it('is not written over by a reading that lacks its pictures', async () => {
    const card = renderThreadCard({
      threadId: 't',
      messageId: 'm1',
      filename: 'Offer.docx',
      sender: 'Jane Doe',
      received: '2026-05-12T09:31:00Z',
      zone: 'UTC',
      original: 'Offer.docx',
      body: 'All\n\n![a](a.png)',
    });
    const files = createFilesFake({ texts: { [CARD]: card } });

    for (const most of [Infinity, 1]) {
      expect(await convert(steady(refusingReads(files, CARD, most)))).toEqual({ kind: 'failed', reason: 'write-failed: held open' });
      expect(files.written.get(CARD)).toBe(card);
    }
  });

  it('is written when there is none yet', async () => {
    const files = createFilesFake();

    expect((await convert(steady(files))).kind).toBe('converted');
    expect(files.written.has(CARD)).toBe(true);
  });
});

describe('the note of a page of a notebook, when the disk does not give it', () => {
  const NOTE = 'kb/OneNote/Notes/Meetings/Kick-off.md';
  const REFUSED: LostPicture = { reason: 'refused', answer: 'permanent: accessDenied' };
  const LEFT = '![](https://graph.microsoft.com/v1.0/me/onenote/resources/1-a/$value)';
  const sync = async (files: FilesFake, day: number, text: string, lost: ReadonlyArray<LostPicture>): Promise<SourceRun> => {
    const page = { id: 'a', title: 'Kick-off', created: '2026-09-01T09:00:00Z', lastModified: '2026-09-01T09:00:00Z', webUrl: '' };
    const reader = createNotebookReaderFake({ sections: { nb: [{ id: 's', name: 'Meetings', group: '' }] }, pages: { s: [page] } });
    const pageMarkdown: typeof reader.pageMarkdown = async (_notebook, _page, report) => {
      for (const picture of lost) report?.(picture);
      return ok(text);
    };
    const run = await createSyncNotebook({ ...depsOf({ files, now: `2026-09-${day}T10:00:00Z`, refused: false, first: false }), reader: { ...reader, pageMarkdown } })({
      notebook: { id: 'nb', name: 'Notes', webUrl: '', site: undefined },
      dryRun: false,
      concurrency: 1,
    });
    if (!run.ok) throw new Error(run.error.message);
    return run.value;
  };

  it('is not written over by a reading that lacks a picture, is named, and gets the picture when it comes', async () => {
    const files = createFilesFake();
    await sync(files, 10, `One ${LEFT}`, [REFUSED]);
    const held = files.written.get(NOTE);
    const run = await sync(steady(refusingReads(files, NOTE, 1)), 11, `Two ${LEFT}`, [REFUSED]);

    expect(files.written.get(NOTE)).toBe(held);
    expect([run.summary.converted, run.notes.failed]).toEqual([0, [{ path: 'Meetings/Kick-off', reason: 'held open' }]]);

    await sync(steady(files), 12, 'All of it', []);
    expect(files.written.get(NOTE)).toContain('All of it');
  });
});

describe('a note that gets its ids, when the disk does not give it', () => {
  it('is named, so that the next run tries again, and one that is gone is not', async () => {
    const files = createFilesFake({ texts: { 'kb/a.md': '---\na: 1\n---\n\nx\n' } });
    const owed = ['a', 'gone'].map((label) => ({ label, path: `kb/${label}.md`, fields: [['item_id', '1']] as const }));

    expect(await stampIds(refusingReads(files, 'kb/a.md'), owed)).toEqual([{ path: 'a', reason: 'its note did not get its ids: held open' }]);
    expect(await stampIds(files, owed)).toStrictEqual([]);
    expect(files.written.get('kb/a.md')).toContain('item_id: "1"');
  });
});

describe('a card that gets its pictures from the disk, when the disk does not give it', () => {
  const STATE = 'kb/Mailbox/.sync-state.json';
  const BOOK = 'kb/Mailbox/threads/t/_attachments/Costs.xlsx';
  const CARD = `${BOOK}.md`;
  const thread = {
    folder: 't',
    conversationIds: ['c'],
    file: 'threads/t/note.md',
    messageIds: ['m'],
    lastMessage: '2026-05-12T09:31:00Z',
    attachments: [],
    inlineImages: [],
    files: [BOOK, CARD],
  };
  const pass = async (files: FilesFake): Promise<BroughtNotes> =>
    createBringPictures({
      files,
      logger: createLoggerFake(),
      progress: createProgressFake(),
      kbRoot: 'kb',
      sizeOf: async () => 10,
      localImages: async () => ok([{ path: 'xl/media/image1.png', bytes: new Uint8Array([1]) }]),
      localMarkdown: async () => ok(''),
    }).mailbox(STATE);

  it('is named and is looked at again by the next run', async () => {
    const files = createFilesFake({ texts: { [STATE]: serializeMailboxState({ ...emptyMailboxState(), threads: { t1: thread } }), [BOOK]: 'raw', [CARD]: '# Costs\n\nbody\n' } });
    const { failed } = await pass(refusingReads(files, CARD));

    expect(failed).toEqual([{ path: 'Mailbox/threads/t/_attachments/Costs.xlsx.md', reason: 'its pictures could not be saved: read-failed: held open' }]);
    expect(JSON.parse(files.written.get(STATE) ?? '').picturesBrought).toBeUndefined();

    expect((await pass(files)).failed).toStrictEqual([]);
    expect(files.written.get(CARD)).toContain('image-01.png');
    expect(JSON.parse(files.written.get(STATE) ?? '').picturesBrought).toBe(true);
  });

  it('is left when it is gone, and is asked for no more', async () => {
    const files = createFilesFake({ texts: { [STATE]: serializeMailboxState({ ...emptyMailboxState(), threads: { t1: thread } }), [BOOK]: 'raw' } });

    expect((await pass(files)).failed).toStrictEqual([]);
    expect(JSON.parse(files.written.get(STATE) ?? '').picturesBrought).toBe(true);
  });
});
