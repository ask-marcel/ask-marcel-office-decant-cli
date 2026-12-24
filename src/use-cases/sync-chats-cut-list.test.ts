import { describe, expect, it } from 'bun:test';
import type { Chat } from '../domain/chat.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import { err } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { createSyncChats } from './sync-chats.ts';
import type { SyncChats, SyncChatsInput } from './sync-chats.ts';
import type { SourceRun } from './sync-site.ts';

const SENT = '2026-11-12T10:00:00.0000000Z';

const chat = (topic: string): Chat => ({ id: `19:${topic}@thread.v2`, kind: 'group', topic, members: ['Jane Doe'], lastMessageAt: SENT });
const message = (topic: string): ChatMessage => ({ id: topic, author: 'Jane Doe', sent: SENT, text: `about ${topic}`, files: [], pictures: 0, webUrl: '' });

const [BUDGET, VENUE] = [chat('Budget'), chat('Venue')];
const NOTES = ['kb/Chats/Budget/2026-11-12.md', 'kb/Chats/Venue/2026-11-12.md'];

// One run on the disk that the run before left, over the chats that Teams lists in it.
type Ran = { readonly done: Awaited<ReturnType<SyncChats>>; readonly warned: ReadonlyArray<string> };

const ask = async (files: FilesFake, listed: ReadonlyArray<Chat>, cut: boolean, follow: Pick<SyncChatsInput, 'all' | 'chat'>): Promise<Ran> => {
  const reader = createChatReaderFake({ chats: listed, messages: Object.fromEntries(listed.map(({ id, topic }) => [id, [message(topic)]])) });
  const [drive, logger, progress, clock] = [createDriveReaderFake(), createLoggerFake(), createProgressFake(), createClockFake('2026-11-14T01:00:00Z')];
  const syncChats = createSyncChats({
    reader: {
      ...reader,
      listChats: async (cutShort) => {
        if (cut) cutShort?.();
        return reader.listChats();
      },
    },
    ...{ drive, files, clock, logger, progress, kbRoot: 'kb', timezone: 'UTC' },
    convertFile: createConvertFile({ reader: drive, files, clock, logger, progress }),
  });
  const done = await syncChats({ dryRun: false, concurrency: 1, maxBytes: 1024, since: undefined, ...follow });
  return { done, warned: logger.calls.map(({ event }) => event).filter((event) => event === 'chats.list-cut') };
};

const run = async (files: FilesFake, listed: ReadonlyArray<Chat>, cut: boolean, follow: Pick<SyncChatsInput, 'all' | 'chat'> = { all: true }): Promise<SourceRun> => {
  const { done } = await ask(files, listed, cut, follow);
  if (!done.ok) throw new Error(done.error.message);
  return done.value;
};

const notesIn = (files: FilesFake): ReadonlyArray<string> => [...files.written.keys()].filter((path) => path.endsWith('2026-11-12.md')).toSorted(compareText);

describe('a list of chats that Teams cuts short', () => {
  it('files the chats it has, names what can be missing one time, and only logs it while it stays so', async () => {
    const files = createFilesFake();
    const { summary, notes } = await run(files, [BUDGET], true);

    expect(summary).toMatchObject({ converted: 1, failed: 1 });
    expect(notes.failed.map(({ path }) => path)).toEqual(['Chats']);
    expect(notes.failed[0]?.reason).toStartWith('Teams said that there are more chats, and gave no way to ask for them. A chat that is not in its list was not read');
    expect(notesIn(files)).toEqual(NOTES.slice(0, 1));

    const { done, warned } = await ask(files, [BUDGET], true, {});
    expect(done).toMatchObject({ ok: true, value: { summary: { failed: 0 }, notes: { failed: [] } } });
    expect(warned).toHaveLength(1);

    await run(files, [BUDGET], false);
    expect((await run(files, [BUDGET], true)).summary.failed).toBe(1);
  });

  it('is no failure for a person whose chats are all in it, and one when a chat they follow is not', async () => {
    const files = createFilesFake();
    expect((await run(files, [BUDGET, VENUE], true, { chat: 'Budget' })).summary).toMatchObject({ converted: 1, failed: 0 });
    expect((await run(files, [BUDGET], true, {})).summary.failed).toBe(0);
    expect((await run(files, [VENUE], true, {})).summary.failed).toBe(1);
  });

  it('is named one more time when the person begins to follow every chat', async () => {
    const files = createFilesFake();
    await run(files, [BUDGET, VENUE], false, { chat: 'Venue' });
    expect((await run(files, [BUDGET], true, {})).summary.failed).toBe(1);
    expect((await run(files, [BUDGET], true, {})).summary.failed).toBe(0);

    const { summary, notes } = await run(files, [BUDGET], true, { all: true });
    expect(summary.failed).toBe(1);
    expect(notes.failed[0]?.reason).toStartWith('Teams said that there are more chats');
    expect((await run(files, [BUDGET], true, { all: true })).summary.failed).toBe(0);
  });

  it('is named by the next run when the first one was killed before its end', async () => {
    const files = createFilesFake();
    const full = {
      ...files,
      writeText: async (path: string, text: string) => (text.includes('listCut') ? err({ kind: 'write-failed' as const, path, message: 'killed' }) : files.writeText(path, text)),
    };
    expect((await ask(full, [BUDGET], true, { all: true })).done.ok).toBe(false);

    expect((await run(files, [BUDGET], true, {})).summary.failed).toBe(1);
  });

  it('is told to a person who asks for a chat by name', async () => {
    const [first, second] = [chat('Offsite one'), chat('Offsite two')];
    const answer = async (listed: ReadonlyArray<Chat>, name: string, cut = true): Promise<string> => {
      const { done } = await ask(createFilesFake(), listed, cut, { chat: name });
      return done.ok ? 'found' : done.error.message;
    };
    const cutShort = 'Teams said that there are more chats, and gave no way to ask for them, so another chat can have this name';

    expect(await answer([BUDGET], 'Venue')).toBe('no chat in the list that Teams gave is named Venue. Teams said that there are more chats, and gave no way to ask for them');
    expect((await ask(createFilesFake(), [BUDGET], true, { chat: 'Venue' })).done).toMatchObject({ error: { cause: 'list-cut', status: 413 } });
    expect((await ask(createFilesFake(), [BUDGET], false, { chat: 'Venue' })).done).toMatchObject({ error: { cause: 'bad-choice' } });
    expect(await answer([BUDGET], 'Venue', false)).toBe('no chat of yours is named Venue');
    expect(await answer([first, second], 'Offsite')).toBe(`Offsite names 2 chats, give more of the name or the id: Offsite one; Offsite two. ${cutShort}`);
    expect(await answer([first], 'Offsite')).toBe(`Offsite is a part of one name, give the whole name or the id: Offsite one. ${cutShort}`);
    expect(await answer([first], 'Offsite', false)).toBe('found');
    expect(await answer([first], 'offsite ONE')).toBe('found');
  });

  it('leaves the notes of a chat that it does not hold where they are', async () => {
    const files = createFilesFake();
    await run(files, [BUDGET, VENUE], false);

    const { summary } = await run(files, [BUDGET], true);

    expect(summary).toMatchObject({ archived: 0, failed: 1 });
    expect(notesIn(files)).toEqual(NOTES);
  });

  it('brings the others, and names nothing, once the list comes whole', async () => {
    const files = createFilesFake();
    await run(files, [BUDGET], true);

    const { summary, notes } = await run(files, [BUDGET, VENUE], false);

    expect(summary).toMatchObject({ converted: 1, failed: 0 });
    expect(notes.failed).toStrictEqual([]);
    expect(notesIn(files)).toEqual(NOTES);
  });
});
