import { describe, expect, it } from 'bun:test';
import type { Chat } from '../domain/chat.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import { pictureMarker } from '../domain/chat-message.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import type { ChatReaderSeed } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import type { ChatReaderError } from './ports/chat-reader.ts';
import { createSyncChats } from './sync-chats.ts';
import type { SourceRun } from './sync-site.ts';

const ROOT = 'kb/Chats';
const STATE_PATH = `${ROOT}/.sync-state.json`;
const BUDGET = '19:aaa111@thread.v2';
const DAY_12 = `${ROOT}/Budget review/2026-11-12.md`;
const DAY_13 = `${ROOT}/Budget review/2026-11-13.md`;

const message = (id: string, sent: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  author: 'Jane Doe',
  sent,
  text: `message ${id}`,
  files: [],
  pictures: 0,
  webUrl: '',
  ...over,
});

const M1 = message('m1', '2026-11-12T10:00:00.0000000Z');
const M2 = message('m2', '2026-11-13T09:00:00.0000000Z');
const M3 = message('m3', '2026-11-13T10:00:00.0000000Z');

const THROTTLED: ChatReaderError = { kind: 'throttled', message: 'TooManyRequests' };

const holding = (messages: ReadonlyArray<ChatMessage>, over: ChatReaderSeed = {}): ChatReaderSeed => {
  const chat: Chat = { id: BUDGET, kind: 'group', topic: 'Budget review', members: ['Jane Doe'], lastMessageAt: messages.at(-1)?.sent ?? '' };
  return { chats: [chat], messages: { [BUDGET]: messages }, ...over };
};

const refusing = (messages: ReadonlyArray<ChatMessage>, error: ChatReaderError = THROTTLED): ChatReaderSeed => holding(messages, { failMessagesOf: { [BUDGET]: error } });

type Ran = { readonly run: SourceRun; readonly days: ReadonlyArray<string>; readonly once: ReadonlyArray<boolean> };

// One run on the disk that the run before left. `once` is how each read of messages was asked for.
const run = async (files: FilesFake, seed: ChatReaderSeed, since?: string): Promise<Ran> => {
  const reader = createChatReaderFake(seed);
  const once: boolean[] = [];
  const drive = createDriveReaderFake();
  const logger = createLoggerFake();
  const progress = createProgressFake();
  const clock = createClockFake('2026-11-14T01:00:00Z');
  const syncChats = createSyncChats({
    reader: {
      ...reader,
      messages: async (chatId, from, only) => {
        once.push(only === true);
        return reader.messages(chatId, from);
      },
    },
    drive,
    files,
    clock,
    logger,
    progress,
    kbRoot: 'kb',
    timezone: 'UTC',
    convertFile: createConvertFile({ reader: drive, files, clock, logger, progress }),
  });
  const done = await syncChats({ dryRun: false, concurrency: 4, maxBytes: 1024, all: true, since });
  if (!done.ok) throw new Error(done.error.message);
  return { run: done.value, days: reader.days, once };
};

const stateOf = (files: FilesFake): ChatsState => JSON.parse(files.written.get(STATE_PATH) ?? '{}') as ChatsState;

const noteOf = (files: FilesFake, path: string): string => files.written.get(path) ?? '';

const UNREAD = [{ path: 'Budget review', reason: 'its messages could not be read: TooManyRequests', chatId: BUDGET }];

describe('a chat whose messages Teams refuses for the moment', () => {
  it('a chat that Teams throttled in three runs is read when Teams answers again, also with no newer message', async () => {
    const files = createFilesFake();
    await run(files, holding([M1]));
    for (let tried = 0; tried < 3; tried += 1) await run(files, refusing([M1, M2]));

    await run(files, holding([M1, M2]));

    expect(noteOf(files, DAY_13)).toContain('message m2');
    expect(stateOf(files).retry).toBeUndefined();
  });

  it('each run that is refused counts the chat as failed and names it, however many there are, and none gives it up', async () => {
    const files = createFilesFake();

    for (let tried = 0; tried < 5; tried += 1) {
      const { run: refused } = await run(files, refusing([M1]));

      expect(refused.summary.failed).toBe(1);
      expect(refused.notes.failed).toEqual(UNREAD);
      expect(refused.notes.givenUp).toStrictEqual([]);
      expect(refused.notes.gaveUp).toBeUndefined();
    }
  });

  it('a chat that lost its Teams sign-in for three runs, which is no error that passes by itself, is read when the sign-in is back', async () => {
    const files = createFilesFake();
    for (let tried = 0; tried < 3; tried += 1) await run(files, refusing([M1], { kind: 'permanent', message: 'Teams did not accept the sign-in' }));

    await run(files, holding([M1]));

    expect(noteOf(files, DAY_12)).toContain('message m1');
  });

  it('a chat that version 0.3.0 gave up is read by the next run, with no new message', async () => {
    const files = createFilesFake();
    await run(files, holding([M1]));
    const givenUp = { attempts: 3, version: M2.sent, name: 'Budget review', reason: 'its messages could not be read: TooManyRequests' };
    files.written.set(STATE_PATH, JSON.stringify({ ...stateOf(files), retry: { [BUDGET]: givenUp } }));

    const { run: healed } = await run(files, holding([M1, M2]));

    expect(noteOf(files, DAY_13)).toContain('message m2');
    expect(healed.notes.givenUp).toStrictEqual([]);
  });

  // Four calls and forty seconds of waits for each refused chat would make each hourly run slow.
  it('a chat refused two runs in a row is asked for with one call and no wait, until it is read', async () => {
    const files = createFilesFake();
    const asked: Array<ReadonlyArray<boolean>> = [];
    for (let tried = 0; tried < 4; tried += 1) asked.push((await run(files, refusing([M1]))).once);
    asked.push((await run(files, holding([M1]))).once);
    asked.push((await run(files, refusing([M1, M2]))).once);

    expect(asked).toEqual([[false], [false], [true], [true], [true], [false]]);
  });

  it('a new message does not bring back the calls and waits of a chat that is still refused', async () => {
    const files = createFilesFake();
    await run(files, refusing([M1]));
    await run(files, refusing([M1]));

    expect((await run(files, refusing([M1, M2]))).once).toEqual([true]);
  });
});

describe('a picture that a refused chat still waits for', () => {
  const SHOWN = message('m2', M2.sent, { text: pictureMarker(0), pictures: 1 });
  const PICTURED = holding([SHOWN], { pictures: { m2: [{ path: 'media/image1.png', bytes: new Uint8Array([1]) }] } });
  const LOST = holding([SHOWN], { failPicturesOf: ['m2'] });

  it('a refused run is no try of the picture, which keeps its limit of three runs', async () => {
    const files = createFilesFake();
    await run(files, refusing([SHOWN]));
    await run(files, refusing([SHOWN]));
    const first = await run(files, LOST);
    const second = await run(files, LOST);

    expect(first.run.notes.failed).toHaveLength(1);
    expect(second.run.notes.gaveUp).toHaveLength(1);
    expect((await run(files, PICTURED)).days).toStrictEqual([]);
  });

  it('a run without access to the chat does not forget the picture, and the run that has access again fetches it', async () => {
    const files = createFilesFake();
    await run(files, LOST);

    const { run: refused } = await run(files, refusing([SHOWN], { kind: 'permanent', status: 403, message: 'Forbidden' }));
    await run(files, PICTURED);

    expect(refused.summary.failed).toBe(0);
    expect(noteOf(files, DAY_13)).toContain('_inline/m2-1.png');
  });
});

describe('a message that Teams hands over late', () => {
  const LATE = message('late', '2026-11-12T11:00:00.0000000Z');

  it('a late message on the day before the last filed day is filed, and the whole day stays in its note', async () => {
    const files = createFilesFake();
    await run(files, holding([M1, M2]));

    const { days } = await run(files, holding([M1, LATE, M2, M3]));

    expect(days).toEqual([`${BUDGET}:2026-11-12`, `${BUDGET}:2026-11-11`]);
    expect(noteOf(files, DAY_12)).toContain('message m1');
    expect(noteOf(files, DAY_12)).toContain('message late');
    expect(noteOf(files, DAY_13)).toContain('message m3');
  });

  it('a chat with no late message is read one time only', async () => {
    const files = createFilesFake();
    await run(files, holding([M1, M2]));

    expect((await run(files, holding([M1, M2, M3]))).days).toEqual([`${BUDGET}:2026-11-12`]);
  });

  it('a day that version 0.3.0 filed, which kept no ids of its messages, takes its late message too', async () => {
    const files = createFilesFake();
    await run(files, holding([M1, M2]));
    const state = stateOf(files);
    const chat = state.chats[BUDGET];
    const days = Object.fromEntries(Object.entries(chat?.days ?? {}).map(([day, { file, hash, messages }]) => [day, { file, hash, messages }]));
    files.written.set(STATE_PATH, JSON.stringify({ ...state, chats: { [BUDGET]: { ...chat, days } } }));

    await run(files, holding([M1, LATE, M2, M3]));

    expect(noteOf(files, DAY_12)).toContain('message late');
  });

  it('on the kept day itself it is filed, with no message from before that day', async () => {
    const files = createFilesFake();
    await run(files, holding([M1, M2]), '2026-11-12');

    const { days } = await run(files, holding([M1, LATE, M2, M3]), '2026-11-12');

    expect(days).toEqual([`${BUDGET}:2026-11-12`, `${BUDGET}:2026-11-11`]);
    expect(noteOf(files, DAY_12)).toContain('message late');
  });

  it('the day before the late day is the kept day itself: it is read, and the late message is filed', async () => {
    const files = createFilesFake();
    await run(files, holding([M1, M2]), '2026-11-11');

    await run(files, holding([M1, LATE, M2, M3]), '2026-11-11');

    expect(noteOf(files, DAY_12)).toContain('message late');
  });

  it('a chat refused at the second read stays as it was, and the next run files the late message', async () => {
    const files = createFilesFake();
    await run(files, holding([M1, M2]));
    const before = noteOf(files, DAY_13);
    let reads = 0;
    const seed = holding([M1, LATE, M2, M3]);
    const failMessagesOf = {
      get [BUDGET](): ChatReaderError | undefined {
        reads += 1;
        return reads === 2 ? THROTTLED : undefined;
      },
    } as unknown as ChatReaderSeed['failMessagesOf'];

    const { run: refused } = await run(files, { ...seed, failMessagesOf });

    expect(refused.notes.failed).toEqual(UNREAD);
    expect(noteOf(files, DAY_13)).toBe(before);

    await run(files, seed);

    expect(noteOf(files, DAY_12)).toContain('message late');
  });
});
