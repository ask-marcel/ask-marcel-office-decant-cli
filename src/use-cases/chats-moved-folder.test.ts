import { describe, expect, it } from 'bun:test';
import type { Chat } from '../domain/chat.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import { emptyChatsState } from '../domain/chat-state.ts';
import type { ChatRecord, ChatsState, DayRecord } from '../domain/chat-state.ts';
import { ok } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { removableWithinKb, withinKb } from './kb-bounds.ts';
import type { Files } from './ports/files.ts';
import { createPrune } from './prune.ts';
import type { NotPutAside } from './put-aside.ts';
import { withKbRoot } from './rooted-files.ts';
import { createSyncChats } from './sync-chats.ts';

const OLD = '/old/kb';
const NEW = '/new/kb';
const CHAT_ID = '19:aaa111@thread.v2';
const STATE = `${NEW}/Chats/.sync-state.json`;

const dayIn = (root: string, folder: string, day: string): DayRecord => ({
  file: `${root}/Chats/${folder}/${day}.md`,
  hash: 'h',
  messages: 1,
  held: [`${root}/Chats/${folder}/${day}/_inline/m1-1.png`],
});

const chatOf = (folder: string, days: ChatRecord['days']): ChatRecord => ({ name: folder, folder, kind: 'group', lastMessageAt: '2026-12-01T09:00:00Z', days });

const stateOf = (chats: ChatsState['chats']): ChatsState => ({ ...emptyChatsState(), follow: 'all', chats });

// The disk after the folder was copied to another place: every note is in both, the state only names
// the first. `recorded` is the folder that the state says it was written in.
const copied = (state: ChatsState, recorded: string | undefined): FilesFake => {
  const texts = Object.values(state.chats)
    .flatMap((chat) => Object.values(chat.days))
    .flatMap((day) => [day.file, ...(day.held ?? [])])
    .flatMap((path) => {
      const inside = path.slice(path.startsWith(`${OLD}/`) ? OLD.length : NEW.length);
      return [
        [`${OLD}${inside}`, 'the old copy'],
        [`${NEW}${inside}`, 'the new copy'],
      ];
    });
  return createFilesFake({ texts: { ...Object.fromEntries(texts), [STATE]: JSON.stringify({ ...state, ...(recorded === undefined ? {} : { $kbRoot: recorded }) }) } });
};

// The disk as the program reaches it: no file outside the knowledge base, each state in its folder.
const asWired = (disk: FilesFake): Files => withKbRoot(withinKb(disk, NEW), NEW);

const under = (disk: FilesFake, root: string): ReadonlyArray<string> =>
  [...disk.written.keys()].filter((path) => path.startsWith(`${root}/`) && path.endsWith('.md')).toSorted(compareText);

const prune = async (disk: FilesFake): Promise<{ readonly stuck: ReadonlyArray<NotPutAside> }> => {
  const files = asWired(disk);
  const pruneDisk = createPruneDiskFake(disk);
  const stuck: NotPutAside[] = [];
  const outcome = await createPrune({
    files,
    disk: { ...pruneDisk, remove: removableWithinKb(pruneDisk.remove, NEW) },
    logger: createLoggerFake(),
    kbRoot: NEW,
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok([]),
    owesDelete: async (missed) => {
      stuck.push(...missed);
    },
  })({ days: 7, dryRun: false, skip: [], keepFolders: [], keepList: new Set(), recordChanges: async () => ok(undefined) });
  expect(outcome.ok).toBe(true);
  return { stuck };
};

const twoDays = (root: string): ChatRecord['days'] => ({ '2026-09-01': dayIn(root, 'Budget review', '2026-09-01'), '2026-12-01': dayIn(root, 'Budget review', '2026-12-01') });

const KEPT = `${NEW}/Chats/Budget review/2026-12-01.md`;

describe('the chats of a knowledge base that was moved or copied to another folder', () => {
  it.each([
    ['names the old folder', OLD],
    ['names no folder', undefined],
    // Version 0.3.0 left the paths of the chats as they were, and named the new folder over them.
    ['names the new folder over the old paths', NEW],
  ])('a prune deletes the old days in the new folder when the state %s', async (_, recorded) => {
    const disk = copied(stateOf({ [CHAT_ID]: chatOf('Budget review', twoDays(OLD)) }), recorded);
    const before = under(disk, OLD);

    const { stuck } = await prune(disk);

    expect(stuck).toStrictEqual([]);
    expect(under(disk, NEW).filter((path) => !path.endsWith('_index.md'))).toEqual([KEPT]);
    expect(disk.written.has(`${NEW}/Chats/Budget review/2026-09-01/_inline/m1-1.png`)).toBe(false);
    expect(under(disk, OLD)).toEqual(before);
    expect(JSON.parse(disk.written.get(STATE) ?? '{}').chats[CHAT_ID].days['2026-12-01']).toEqual({ ...dayIn(NEW, 'Budget review', '2026-12-01'), links: {}, versions: {} });
  });

  // A copy that 0.3.0 updated after the move holds days of both folders, and a chat can have the name
  // of a folder of the knowledge base.
  it('each day is read from its own folder when the state holds paths of more than one', async () => {
    const mixed = stateOf({
      [CHAT_ID]: chatOf('Budget review', { '2026-09-01': dayIn(OLD, 'Budget review', '2026-09-01'), '2026-12-01': dayIn(NEW, 'Budget review', '2026-12-01') }),
      '19:bbb222@thread.v2': chatOf('Chats', { '2026-09-02': dayIn('/older/Chats/kb', 'Chats', '2026-09-02') }),
    });
    const disk = copied(mixed, NEW);
    disk.written.set(`${NEW}/Chats/Chats/2026-09-02.md`, 'the new copy');

    const { stuck } = await prune(disk);

    expect(stuck).toStrictEqual([]);
    expect(under(disk, NEW).filter((path) => !path.endsWith('_index.md'))).toEqual([KEPT]);
  });

  // `/old/kb/Chats` is not the knowledge base, though `Calendar` is the name of one of its folders.
  it('a chat with the name of a folder of the knowledge base is read in its place when the state names no folder', async () => {
    const disk = copied(stateOf({ [CHAT_ID]: chatOf('Calendar', { '2026-12-01': dayIn(OLD, 'Calendar', '2026-12-01') }) }), undefined);

    const read = await asWired(disk).readText(STATE);

    expect(read.ok ? JSON.parse(read.value).chats[CHAT_ID].days['2026-12-01'] : undefined).toEqual(dayIn(NEW, 'Calendar', '2026-12-01'));
  });

  it('a file that a prune still owes is deleted in the new folder', async () => {
    const owed = `${OLD}/Chats/Budget review/2026-09-01.md`;
    const disk = copied({ ...stateOf({ [CHAT_ID]: chatOf('Budget review', { '2026-12-01': dayIn(OLD, 'Budget review', '2026-12-01') }) }), pruneOwed: [owed] }, NEW);
    disk.written.set(owed, 'the old copy');
    disk.written.set(owed.replace(OLD, NEW), 'the new copy');

    const { stuck } = await prune(disk);

    expect(stuck).toStrictEqual([]);
    expect(disk.written.has(owed.replace(OLD, NEW))).toBe(false);
    expect(disk.written.has(owed)).toBe(true);
  });

  // A reason and a name can hold the words of a path: only the files of the days are paths.
  it('the words of a chat stay as they are', async () => {
    const words = `${OLD}/Chats/Budget review/2026-12-01.md`;
    const disk = copied({ ...stateOf({ [CHAT_ID]: { ...chatOf('Budget review', twoDays(OLD)), name: words } }) }, NEW);

    const read = await asWired(disk).readText(STATE);

    expect(read.ok ? JSON.parse(read.value).chats[CHAT_ID].name : '').toBe(words);
  });

  it('the version before of a day that changed goes to the archive of the new folder', async () => {
    const chat: Chat = { id: CHAT_ID, kind: 'group', topic: 'Budget review', members: ['Jane Doe'], lastMessageAt: '2026-12-01T10:00:00Z' };
    const message = (id: string, sent: string): ChatMessage => ({ id, author: 'Jane Doe', sent, text: `message ${id}`, files: [], pictures: 0, webUrl: '', mine: false });
    const disk = copied(stateOf({ [CHAT_ID]: chatOf('Budget review', { '2026-12-01': dayIn(OLD, 'Budget review', '2026-12-01') }) }), NEW);
    const files = asWired(disk);
    const drive = createDriveReaderFake();
    const clock = createClockFake('2026-12-03T09:00:00Z');
    const logger = createLoggerFake();

    await createSyncChats({
      reader: createChatReaderFake({ chats: [chat], messages: { [CHAT_ID]: [message('m1', '2026-12-01T09:00:00Z'), message('m2', '2026-12-01T10:00:00Z')] } }),
      drive,
      files,
      clock,
      logger,
      progress: createProgressFake(),
      kbRoot: NEW,
      timezone: 'UTC',
      convertFile: createConvertFile({ reader: drive, files, clock, logger, progress: createProgressFake() }),
    })({ dryRun: false, concurrency: 1, maxBytes: 1024 });

    expect(disk.written.get(`${NEW}/_archive/2026-12-03/Chats/Budget review/2026-12-01.md`)).toBe('the new copy');
    expect(disk.written.get(KEPT)).toContain('message m2');
    expect(disk.written.get(KEPT.replace(NEW, OLD))).toBe('the old copy');
  });
});
