import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { Chat } from '../domain/chat.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import type { GroupThread } from '../domain/group-thread.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import type { MessageRecord } from '../domain/message-record.ts';
import { err, ok } from '../domain/result.ts';
import { threadIdOf } from '../domain/thread-id.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncChats } from './sync-chats.ts';
import { createSyncGroup } from './sync-group.ts';

const REFUSED: StepError = { step: 'recordChanges', cause: 'write-failed', message: 'disk full' };

// A change file on a disk that is full for the first row only: a second item is in progress then, and
// its row would go in the file.
const fullForTheFirst = (rows: Change[]): RecordChanges => {
  let asked = 0;
  return async (given) => {
    asked += 1;
    if (asked === 1) return err(REFUSED);
    rows.push(...given);
    return ok(undefined);
  };
};

const takeInto = (rows: Change[]): RecordChanges => {
  return async (given) => {
    rows.push(...given);
    return ok(undefined);
  };
};

const GROUP = { id: '0d3b-group', name: 'Northwind Leadership Team', mail: 'NorthwindLeadershipTeam@example.com' };
const NEWER: GroupThread = { id: 'AAQkAD-newer', topic: 'Newer', lastDelivered: '2026-07-20T10:00:00Z', hasAttachments: false };
const OLDER: GroupThread = { id: 'AAQkAD-older', topic: 'Older', lastDelivered: '2026-07-19T10:00:00Z', hasAttachments: false };

const post = (thread: GroupThread): MessageRecord => ({
  ...{ id: `post of ${thread.id}`, received: thread.lastDelivered, subject: thread.topic, from: { name: 'Jane Doe', address: 'jane@example.com' }, to: [], cc: [] },
  ...{ folderId: '', flag: '', importance: '', categories: [], folder: '', draft: false, internetMessageId: '', preview: '', attachments: [], linked: [] },
});

const recordOf = (thread: GroupThread): ThreadRecord => ({
  ...{ folder: thread.topic, conversationIds: [`${GROUP.id}|${thread.id}`], file: `threads/${thread.topic}/note.md`, attachments: [], inlineImages: [] },
  ...{ messageIds: [`post of ${thread.id}`], lastMessage: thread.lastDelivered, messages: [post(thread)] },
});

const syncGroup = (files: FilesFake, recordChanges: RecordChanges): ReturnType<ReturnType<typeof createSyncGroup>> =>
  createSyncGroup({
    reader: createGroupReaderFake({ threads: { [GROUP.id]: [NEWER, OLDER] }, own: ['me@example.com'] }),
    files,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake('2026-11-17T09:00:02.123Z'),
    kbRoot: 'kb',
    renderThreadFor: () => async (work) => {
      const thread = work.conversationIds.some((id) => id.includes(OLDER.id)) ? OLDER : NEWER;
      return ok({ kind: 'rendered', thread: { record: recordOf(thread), linked: {}, attachments: {}, filesSkipped: [], filesFailed: [] } });
    },
  })({ group: GROUP, maxBytes: 1024, concurrency: 2, dryRun: false, recordChanges });

const BUDGET: Chat = { id: '19:aaa111@thread.v2', kind: 'group', topic: 'Budget review', members: ['Jane Doe'], lastMessageAt: '2026-11-13T10:00:00Z' };
const PLANNING: Chat = { id: '19:bbb222@thread.v2', kind: 'group', topic: 'Planning', members: ['Jane Doe'], lastMessageAt: '2026-11-13T08:00:00Z' };

const message = (chat: Chat): ChatMessage => ({
  ...{ id: chat.id, author: 'Jane Doe', sent: chat.lastMessageAt, text: 'hello', files: [], pictures: 0, webUrl: '', mine: false },
});

const syncChats = (files: FilesFake, recordChanges: RecordChanges): ReturnType<ReturnType<typeof createSyncChats>> => {
  const drive = createDriveReaderFake();
  const clock = createClockFake('2026-11-14T01:00:00Z');
  const logger = createLoggerFake();
  return createSyncChats({
    reader: createChatReaderFake({ chats: [BUDGET, PLANNING], messages: { [BUDGET.id]: [message(BUDGET)], [PLANNING.id]: [message(PLANNING)] } }),
    drive,
    files,
    clock,
    logger,
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    convertFile: createConvertFile({ reader: drive, files, clock, logger, progress: createProgressFake() }),
  })({ dryRun: false, concurrency: 2, maxBytes: 1024, all: true, recordChanges });
};

describe('a row that cannot be written while a second item is in progress', () => {
  // The next run starts from the newest thread on record, so the newer one on record would hide the older.
  it('stops a group inbox before the newer thread is saved, and the next run gives the rows of both threads', async () => {
    const files = createFilesFake();
    const next: Change[] = [];

    const first = await syncGroup(files, fullForTheFirst([]));
    await syncGroup(files, takeInto(next));

    expect(first).toEqual(err(REFUSED));
    expect(next.map((row) => row.key)).toEqual([threadIdOf(OLDER.id), threadIdOf(NEWER.id)]);
  });

  it('stops the chats with the cause of the row, and the next run gives the rows of both chats', async () => {
    const files = createFilesFake();
    const next: Change[] = [];

    const first = await syncChats(files, fullForTheFirst([]));
    await syncChats(files, takeInto(next));

    expect(first).toEqual(err(REFUSED));
    expect(next).toHaveLength(2);
    expect(new Set(next.map((row) => row.chatId))).toEqual(new Set([BUDGET.id, PLANNING.id]));
  });
});
