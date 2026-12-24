import { describe, expect, it } from 'bun:test';
import { parseRefusedLinks, serializeRefusedLinks } from '../domain/refused-link.ts';
import type { RefusedLink } from '../domain/refused-link.ts';
import { NO_ACCESS_REASON } from '../domain/report.ts';
import { err } from '../domain/result.ts';
import type { DriveReaderError } from './ports/drive-reader.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createLastTries } from './last-tries.ts';
import { askRefusedLinks, linkingThreads } from './refused-links.ts';
import type { LinkingNote, RefusedLinks } from './refused-links.ts';

const LIST = 'kb/Mailbox/.refused-links.json';
const ITEM = { driveId: 'b!one', itemId: '01ABC' };
const entry = (over: Partial<RefusedLink> = {}): RefusedLink => ({ where: 't1', link: ITEM, days: 1, asked: '2026-09-10', ...over });
// A thread that links to a file no other thread links to.
const own = (where: string): RefusedLink => entry({ where, link: { driveId: 'b!one', itemId: where } });
const CARD = 'kb/Mailbox/threads/t1/_linked/Venue.docx.md';
const note = (over: Partial<LinkingNote> = {}): LinkingNote => ({ where: 't1', files: [CARD], links: { 'b!one:01ABC': 'Venue.docx' }, versions: {}, ...over });

type Ran = { readonly links: RefusedLinks; readonly probe: DriveReaderFake; readonly files: FilesFake; readonly logger: LoggerFake };

// One look at the refused links of a mailbox, on a source that refuses each of them.
const look = async (files: FilesFake, notes: ReadonlyArray<LinkingNote>, disk: Partial<FilesFake> = {}): Promise<Ran> => {
  const probe = createDriveReaderFake({ failWith: { kind: 'permanent', status: 403, message: 'accessDenied' } });
  const logger = createLoggerFake();
  const links = await askRefusedLinks({ probe, files: { ...files, ...disk }, clock: createClockFake('2026-09-11T08:00:00Z'), logger }, 'kb/Mailbox', notes);
  return { links, probe, files, logger };
};

const listOn = (files: FilesFake): ReadonlyArray<RefusedLink> => parseRefusedLinks(JSON.parse(files.written.get(LIST) ?? '{}'));

const withList = async (links: ReadonlyArray<RefusedLink>): Promise<FilesFake> => {
  const files = createFilesFake();
  await files.writeText(LIST, serializeRefusedLinks(links));
  return files;
};

describe('the list of the linked files that a source refused', () => {
  it('drops the files of a note that the source no longer has, and asks for none of them', async () => {
    const { probe, files } = await look(await withList([entry(), entry({ where: 'gone' })]), [note()]);

    expect(probe.calls).toEqual(['item:01ABC']);
    expect(listOn(files)).toEqual([entry({ days: 2, asked: '2026-09-11' })]);
  });

  it('is written only when it changes', async () => {
    const files = await withList([entry({ days: 3 })]);
    const writes = files.writeLog.length;
    const { links } = await look(files, [note()]);
    expect(links.opened).toStrictEqual([]);
    await links.note('t2', []);
    expect(files.writeLog).toHaveLength(writes);

    await links.note('t2', [ITEM]);
    expect(files.writeLog).toHaveLength(writes + 1);
    expect(listOn(files)).toEqual([entry({ days: 3 }), entry({ where: 't2', asked: '2026-09-11' })]);
  });

  it('takes in what each note says, one after the other, and writes the same list only one time', async () => {
    const { links, files } = await look(await withList([]), [note()]);
    const writes = files.writeLog.length;

    for (const where of ['t1', 't2', 't2']) await links.note(where, [ITEM]);

    expect(listOn(files)).toEqual([entry({ asked: '2026-09-11' }), entry({ where: 't2', asked: '2026-09-11' })]);
    expect(files.writeLog).toHaveLength(writes + 2);
  });

  it('names a note one time when two of its files open, and asks for them no more on that day', async () => {
    const second = { driveId: 'b!one', itemId: '01DEF' };
    const files = await withList([entry(), entry({ link: second })]);
    const file = { id: '01ABC', name: 'Venue.docx', kind: 'file' as const, size: 1, path: 'Venue.docx', lastModified: '', cTag: 'c1', webUrl: '' };
    const probe = createDriveReaderFake({ items: { '01ABC': file, '01DEF': { ...file, id: '01DEF' } } });

    const { opened } = await askRefusedLinks({ probe, files, clock: createClockFake('2026-09-11T08:00:00Z'), logger: createLoggerFake() }, 'kb/Mailbox', [note()]);

    expect(opened).toEqual(['t1']);
    expect(listOn(files)).toEqual([entry({ asked: '2026-09-11' }), entry({ link: second, asked: '2026-09-11' })]);
  });

  it('takes from the cards of version 0.3.0 only the files that a card names as no access', async () => {
    const cases: ReadonlyArray<readonly [string, LinkingNote, number]> = [
      [`> ${NO_ACCESS_REASON}`, note(), 1],
      ['> It is a folder at the source, so there was nothing to pull.', note(), 0],
      [`> ${NO_ACCESS_REASON}`, note({ versions: { 'b!one:01ABC': 'c1' } }), 0],
      [`> ${NO_ACCESS_REASON}`, note({ files: [] }), 0],
    ];
    for (const [card, held, calls] of cases) {
      const files = createFilesFake();
      await files.writeText(CARD, card);
      expect((await look(files, [held])).probe.calls).toHaveLength(calls);
    }
  });

  it('looks only at the card of the file, and passes over one that cannot be read', async () => {
    const files = createFilesFake();
    const attached = 'kb/Mailbox/threads/t1/Venue.docx.md';
    await files.writeText(attached, 'an attachment of the same name');
    expect((await look(files, [note()])).probe.calls).toHaveLength(0);

    files.written.delete(LIST);
    await files.writeText(CARD, NO_ACCESS_REASON);
    expect((await look(files, [note({ files: [attached, CARD] })])).probe.calls).toHaveLength(1);
  });

  it('finds the card of such a file among the files of its note, and keeps where the file is', async () => {
    const files = createFilesFake();
    await files.writeText('kb/Mailbox/threads/t1/t1.md', 'the note');
    await files.writeText(CARD, NO_ACCESS_REASON);

    await look(files, [note({ files: ['kb/Mailbox/threads/t1/t1.md', CARD] })]);

    expect(listOn(files)).toEqual([entry({ days: 3, asked: '2026-09-11' })]);
  });

  it('takes the files, the links and the versions of a thread as its state holds them', () => {
    const bare = { folder: 't1', conversationIds: [], file: 'threads/t1/t1.md', messageIds: [], lastMessage: '', attachments: [], inlineImages: [] };

    expect(linkingThreads({ t1: bare, t2: { ...bare, files: [CARD], links: { a: 'Venue.docx' }, linkedVersions: { a: 'c1' } } })).toEqual([
      { where: 't1', files: [], links: {}, versions: {} },
      { where: 't2', files: [CARD], links: { a: 'Venue.docx' }, versions: { a: 'c1' } },
    ]);
  });

  it('counts each refusal as a day, whatever its words, and an answer that says nothing of the file as none', async () => {
    const cases: ReadonlyArray<readonly [DriveReaderError, number]> = [
      [{ kind: 'permanent', status: 400, message: 'invalidRequest' }, 2],
      [{ kind: 'permanent', status: 423, message: 'locked' }, 2],
      [{ kind: 'permanent', message: 'it is in another organization', elsewhere: true }, 2],
      [{ kind: 'protected', message: 'the link asks for a password' }, 2],
      [{ kind: 'transient', message: 'no answer' }, 1],
      [{ kind: 'auth', message: 'sign in again' }, 1],
    ];
    for (const [failWith, days] of cases) {
      const files = await withList([entry()]);
      await askRefusedLinks({ probe: createDriveReaderFake({ failWith }), files, clock: createClockFake('2026-09-11T08:00:00Z'), logger: createLoggerFake() }, 'kb/Mailbox', [
        note(),
      ]);
      expect(listOn(files)).toEqual([entry({ days, asked: '2026-09-11' })]);
    }
  });

  it('asks one time in a run for a file that many threads, and another source, link to', async () => {
    const threads = ['t1', 't2', 't3', 't4', 't5'];
    const busy = createDriveReaderFake({ failWith: { kind: 'throttled', message: 'busy' } });
    const gone = createDriveReaderFake({ failWith: { kind: 'permanent', status: 404, message: 'gone' } });
    for (const probe of [busy, gone]) {
      const run = { probe, clock: createClockFake('2026-09-11T08:00:00Z'), logger: createLoggerFake(), lastTries: createLastTries(async (work) => work()), answers: new Map() };
      const other = { where: 't1', link: { url: 'https://contoso.sharepoint.com/other' } };
      const files = await withList([...threads.map((where) => entry({ where })), entry(other)]);

      await askRefusedLinks(
        { ...run, files },
        'kb/Mailbox',
        threads.map((where) => note({ where }))
      );
      await askRefusedLinks({ ...run, files: await withList([entry()]) }, 'kb/Mailbox', [note()]);

      expect(probe.calls).toHaveLength(2);
      expect(listOn(files).every(({ asked }) => asked === '2026-09-11')).toBe(true);
    }
  });

  it('makes each call without waits, stops asking after three busy answers in a row, and keeps the rest for the next run', async () => {
    const files = await withList(['t1', 't2', 't3', 't4'].map(own));
    const probe = createDriveReaderFake({ failWith: { kind: 'throttled', message: 'Graph is busy' } });
    const hurried: number[] = [];
    const lastTries = createLastTries(async (work) => {
      hurried.push(probe.calls.length);
      return work();
    });

    const notes = ['t1', 't2', 't3', 't4'].map((where) => note({ where }));
    const { opened } = await askRefusedLinks({ probe, files, clock: createClockFake('2026-09-11T08:00:00Z'), logger: createLoggerFake(), lastTries }, 'kb/Mailbox', notes);

    expect(opened).toStrictEqual([]);
    expect(hurried).toEqual([0, 1, 2]);
    expect(probe.calls).toHaveLength(3);
    expect(listOn(files)).toEqual([{ ...own('t1'), asked: '2026-09-11' }, { ...own('t2'), asked: '2026-09-11' }, { ...own('t3'), asked: '2026-09-11' }, own('t4')]);
  });

  it('does not take a refused file for a busy source', async () => {
    const files = await withList(['t1', 't2', 't3', 't4'].map(own));
    const probe = createDriveReaderFake({ failWith: { kind: 'permanent', status: 403, message: 'accessDenied' } });
    const notes = ['t1', 't2', 't3', 't4'].map((where) => note({ where }));

    await askRefusedLinks(
      { probe, files, clock: createClockFake('2026-09-11T08:00:00Z'), logger: createLoggerFake(), lastTries: createLastTries(async (work) => work()) },
      'kb/Mailbox',
      notes
    );

    expect(probe.calls).toHaveLength(4);
  });

  it('asks for nothing when the list cannot be read, and goes on when it cannot be written', async () => {
    const broken = createFilesFake();
    await broken.writeText(LIST, '{');
    await broken.writeText(CARD, NO_ACCESS_REASON);
    expect((await look(broken, [note()])).probe.calls).toHaveLength(0);

    const locked = createFilesFake();
    await locked.writeText(CARD, NO_ACCESS_REASON);
    const unread = {
      readText: async (path: string): ReturnType<FilesFake['readText']> => (path === LIST ? err({ kind: 'read-failed' as const, path, message: 'locked' }) : locked.readText(path)),
    };
    expect((await look(locked, [note()], unread)).probe.calls).toHaveLength(0);

    const full = { writeText: async (path: string) => err({ kind: 'write-failed' as const, path, message: 'disk full' }) };
    const { logger } = await look(await withList([entry()]), [note()], full);
    expect(logger.calls).toEqual([{ level: 'warn', event: 'refused-links.unsaved', meta: { cause: 'write-failed' } }]);
  });
});
