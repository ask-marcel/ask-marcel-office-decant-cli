import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { Chat } from '../domain/chat.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncChats } from './sync-chats.ts';

const CHAT_ID = '19:aaa111@thread.v2';
const STATE_PATH = 'kb/Chats/.sync-state.json';
const NOTE = 'Chats/Budget review/2026-11-13.md';

const chat = (lastMessageAt: string): Chat => ({ id: CHAT_ID, kind: 'group', topic: 'Budget review', members: ['Jane Doe'], lastMessageAt });

const message = (id: string, sent: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  ...{ id, author: 'Jane Doe', sent, text: `message ${id}`, files: [], pictures: 0, webUrl: '', mine: false },
  ...over,
});

const FIRST = [message('m1', '2026-11-13T09:00:00Z'), message('m2', '2026-11-13T10:00:00Z')];

// A second chat, read after the first one.
const OTHER_ID = '19:0000-jane_0000-me@unq.gbl.spaces';
const OTHER: Chat = { id: OTHER_ID, kind: 'oneOnOne', topic: '', members: ['Jane Doe'], lastMessageAt: '2026-11-13T08:00:00Z' };

type Seeds = {
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly lastMessageAt?: string;
  readonly onto?: FilesFake;
  readonly dryRun?: boolean;
  // The change file refuses each row, as a full disk does.
  readonly refuseRows?: boolean;
  // The second chat is there too.
  readonly withOther?: boolean;
  // The messages of the chat cannot be read.
  readonly unread?: boolean;
};

type Synced = {
  readonly changes: ReadonlyArray<Change>;
  readonly files: FilesFake;
  readonly result: Awaited<ReturnType<ReturnType<typeof createSyncChats>>>;
  // The state file as it was when each row was recorded.
  readonly stateAtRecord: ReadonlyArray<string | undefined>;
  readonly calls: ReadonlyArray<string>;
};

const changesOf = async (seeds: Seeds): Promise<Synced> => {
  const changes: Change[] = [];
  const stateAtRecord: Array<string | undefined> = [];
  const files = seeds.onto ?? createFilesFake();
  const drive = createDriveReaderFake();
  const clock = createClockFake('2026-11-14T01:00:00Z');
  const logger = createLoggerFake();
  const reader = createChatReaderFake({
    chats: [chat(seeds.lastMessageAt ?? '2026-11-13T10:00:00Z'), ...(seeds.withOther === true ? [OTHER] : [])],
    messages: { [CHAT_ID]: seeds.messages, [OTHER_ID]: [message('o1', '2026-11-13T08:00:00Z')] },
    ...(seeds.unread === true ? { failMessagesOf: { [CHAT_ID]: { kind: 'transient' as const, message: 'throttled' } } } : {}),
  });
  const syncChats = createSyncChats({
    reader,
    drive,
    files,
    clock,
    logger,
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    convertFile: createConvertFile({ reader: drive, files, clock, logger, progress: createProgressFake() }),
  });
  const recordChanges = async (rows: ReadonlyArray<Change>): Promise<Result<void, StepError>> => {
    stateAtRecord.push(files.written.get(STATE_PATH));
    if (seeds.refuseRows === true) return err({ step: 'recordChanges', cause: 'write-failed', message: 'disk full' });
    changes.push(...rows);
    return ok(undefined);
  };
  const result = await syncChats({ dryRun: seeds.dryRun ?? false, concurrency: 1, maxBytes: 1024, all: true, recordChanges });
  return { changes, files, result, stateAtRecord, calls: reader.calls };
};

// A second run on the disk of a first run that filed the day of `FIRST`.
const after = async (messages: ReadonlyArray<ChatMessage>, lastMessageAt: string, over: Partial<Seeds> = {}): Promise<Synced> => {
  const first = await changesOf({ messages: FIRST });
  return changesOf({ messages, lastMessageAt, onto: first.files, ...over });
};

const daysIn = (state: string | undefined): Readonly<Record<string, unknown>> => (JSON.parse(state ?? '{}') as Partial<ChatsState>).chats?.[CHAT_ID]?.days ?? {};

describe('the rows the chats give for the change file', () => {
  it('a first day of a chat is added, keyed by the chat and the day, with each of its messages new, by another person', async () => {
    const { changes } = await changesOf({ messages: FIRST });
    expect(changes).toEqual([
      {
        sourceKind: 'chats',
        source: 'Chats',
        key: `${CHAT_ID}/2026-11-13`,
        kind: 'added',
        what: ['new_message'],
        who: 'other',
        when: '2026-11-13T10:00:00Z',
        path: NOTE,
        chatId: CHAT_ID,
        day: '2026-11-13',
        newMessageIds: ['m1', 'm2'],
        editedMessageIds: [],
        removedMessageIds: [],
      },
    ]);
  });

  it('your new message updates its day as a new message by you, and the row says where the note before went', async () => {
    const { changes } = await after([...FIRST, message('m3', '2026-11-13T11:00:00Z', { mine: true })], '2026-11-13T11:00:00Z');
    expect(changes).toEqual([
      expect.objectContaining({
        kind: 'updated',
        what: ['new_message'],
        who: 'me',
        when: '2026-11-13T11:00:00Z',
        archivePath: `_archive/2026-11-14/${NOTE}`,
        newMessageIds: ['m3'],
        editedMessageIds: [],
        removedMessageIds: [],
      }),
    ]);
  });

  it('a message edited by another person and a message deleted give one row that names each, with no time', async () => {
    const edited = message('m1', '2026-11-13T09:00:00Z', { text: 'message m1, corrected' });
    const { changes } = await after([edited], '2026-11-13T12:00:00Z');
    expect(changes).toEqual([
      expect.objectContaining({ kind: 'updated', what: ['content', 'removed_message'], who: 'other', newMessageIds: [], editedMessageIds: ['m1'], removedMessageIds: ['m2'] }),
    ]);
    expect(changes[0]?.when).toBeUndefined();
  });

  it('a deleted message alone does not say who deleted it', async () => {
    const { changes } = await after([FIRST[0] as ChatMessage], '2026-11-13T12:00:00Z');
    expect(changes).toEqual([expect.objectContaining({ what: ['removed_message'], who: 'unknown', removedMessageIds: ['m2'] })]);
  });

  it('a day with no message left is removed, with the note it had and where the note went', async () => {
    const { changes } = await after([message('m9', '2026-11-14T00:30:00Z')], '2026-11-14T00:30:00Z');
    expect(changes).toContainEqual({
      sourceKind: 'chats',
      source: 'Chats',
      key: `${CHAT_ID}/2026-11-13`,
      kind: 'removed',
      what: ['removed_message'],
      who: 'unknown',
      path: NOTE,
      archivePath: `_archive/2026-11-14/${NOTE}`,
      chatId: CHAT_ID,
      day: '2026-11-13',
      newMessageIds: [],
      editedMessageIds: [],
      removedMessageIds: ['m1', 'm2'],
    });
  });

  it('a day written before the ids gives one row of content with no ids, and none when its messages are the same', async () => {
    const first = await changesOf({ messages: FIRST });
    const state = JSON.parse(first.files.written.get(STATE_PATH) ?? '{}') as ChatsState;
    const day = state.chats[CHAT_ID]?.days['2026-11-13'];
    const older = { ...day, ids: undefined };
    const legacy = { ...state, chats: { [CHAT_ID]: { ...state.chats[CHAT_ID], days: { '2026-11-13': older } } } };
    await first.files.writeText(STATE_PATH, JSON.stringify(legacy));
    const changed = await changesOf({ messages: [...FIRST, message('m3', '2026-11-13T11:00:00Z')], lastMessageAt: '2026-11-13T11:00:00Z', onto: first.files });
    expect(changed.changes).toEqual([expect.objectContaining({ kind: 'updated', what: ['content'], who: 'unknown', chatId: CHAT_ID, day: '2026-11-13' })]);
    expect(changed.changes[0]?.newMessageIds).toBeUndefined();
  });

  it('a day written again with the same messages, for a file that did not arrive before, gives no row', async () => {
    const shared = [message('m1', '2026-11-13T09:00:00Z', { files: [{ name: 'Budget.xlsx', url: 'https://example.com/budget' }] })];
    const first = await changesOf({ messages: shared, lastMessageAt: '2026-11-13T09:00:00Z' });
    const again = await changesOf({ messages: shared, lastMessageAt: '2026-11-13T09:00:00Z', onto: first.files });
    expect(first.changes).toHaveLength(1);
    expect(again.calls).toContain(`messages:${CHAT_ID}`);
    expect(again.changes).toStrictEqual([]);
  });

  it('a day filed before ask-marcel-office-sync knew who wrote each message is not written again, and gives no row, when it learns it', async () => {
    const unknown = FIRST.map((held) => ({ ...held, mine: undefined }));
    const first = await changesOf({ messages: unknown });
    const mark = first.files.writeLog.length;
    const again = await changesOf({ messages: FIRST, lastMessageAt: '2026-11-13T12:00:00Z', onto: first.files });
    expect(again.changes).toStrictEqual([]);
    expect(first.files.writeLog.slice(mark)).not.toContain(`kb/${NOTE}`);
  });

  it('your message and the message of another person on one day give a row by another person', async () => {
    const { changes } = await changesOf({ messages: [message('m1', '2026-11-13T09:00:00Z', { mine: true }), message('m2', '2026-11-13T10:00:00Z')] });
    expect(changes).toEqual([expect.objectContaining({ kind: 'added', who: 'other' })]);
  });

  it('a read that did not know who you are gives a row that does not say who wrote the messages', async () => {
    const { changes } = await changesOf({ messages: FIRST.map((held) => ({ ...held, mine: undefined })) });
    expect(changes).toEqual([expect.objectContaining({ kind: 'added', who: 'unknown' })]);
  });

  it('a message with no time gives a row with no time', async () => {
    const { changes } = await changesOf({ messages: [message('m1', '')] });
    expect(changes).toEqual([expect.objectContaining({ kind: 'added', newMessageIds: ['m1'] })]);
    expect(changes[0]?.when).toBeUndefined();
  });

  it('a chat whose messages cannot be read gives no row', async () => {
    const { changes } = await changesOf({ messages: FIRST, unread: true });
    expect(changes).toStrictEqual([]);
  });

  it('a dry run gives no row', async () => {
    expect((await changesOf({ messages: FIRST, dryRun: true })).changes).toStrictEqual([]);
  });
});

describe('the rows of the chats on disk before their state', () => {
  it('the row of a new day is recorded while the state file does not yet hold the day', async () => {
    const { stateAtRecord, files } = await changesOf({ messages: FIRST });
    expect(stateAtRecord).toHaveLength(1);
    expect(daysIn(stateAtRecord[0])['2026-11-13']).toBeUndefined();
    expect(daysIn(files.written.get(STATE_PATH))['2026-11-13']).toBeDefined();
  });

  it('a row that cannot be written stops the chats before the next chat is read', async () => {
    const { calls } = await changesOf({ messages: FIRST, refuseRows: true, withOther: true });
    expect(calls.filter((call) => call.startsWith('messages:'))).toEqual([`messages:${CHAT_ID}`]);
  });

  it('a row that cannot be written stops the chats before the day is saved', async () => {
    const { result, files } = await changesOf({ messages: FIRST, refuseRows: true });
    expect(result).toEqual(err({ step: 'recordChanges', cause: 'write-failed', message: 'disk full' }));
    expect(daysIn(files.written.get(STATE_PATH))['2026-11-13']).toBeUndefined();
  });
});
