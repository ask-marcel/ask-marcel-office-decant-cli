import { describe, expect, it } from 'bun:test';
import type { Chat } from '../domain/chat.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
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
import type { SourceRun } from './sync-site.ts';

const SENT = '2026-11-12T10:00:00.0000000Z';

const chat = (topic: string): Chat => ({ id: `19:${topic}@thread.v2`, kind: 'group', topic, members: ['Jane Doe'], lastMessageAt: SENT });
const message = (topic: string): ChatMessage => ({ id: topic, author: 'Jane Doe', sent: SENT, text: `about ${topic}`, files: [], pictures: 0, webUrl: '' });

const [BUDGET, VENUE] = [chat('Budget'), chat('Venue')];
const NOTES = ['kb/Chats/Budget/2026-11-12.md', 'kb/Chats/Venue/2026-11-12.md'];

// One run on the disk that the run before left, over the chats that Teams lists in it.
const run = async (files: FilesFake, listed: ReadonlyArray<Chat>, cut: boolean): Promise<SourceRun> => {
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
  const done = await syncChats({ dryRun: false, concurrency: 1, maxBytes: 1024, all: true, since: undefined });
  if (!done.ok) throw new Error(done.error.message);
  return done.value;
};

const notesIn = (files: FilesFake): ReadonlyArray<string> => [...files.written.keys()].filter((path) => path.endsWith('2026-11-12.md')).toSorted(compareText);

describe('a list of chats that Teams cuts short', () => {
  it('files the chats it has, and counts and names what is missing in each run', async () => {
    const files = createFilesFake();

    for (const converted of [1, 0]) {
      const { summary, notes } = await run(files, [BUDGET], true);

      expect(summary).toMatchObject({ converted, failed: 1 });
      expect(notes.failed).toEqual([
        {
          path: 'Chats',
          reason: 'Teams said that there are more chats, and gave no way to ask for them. A chat that is not in its list was not read, and the next run asks again',
        },
      ]);
    }
    expect(notesIn(files)).toEqual(NOTES.slice(0, 1));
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
