import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { threadChanges } from '../domain/mail-changes.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import type { MessageRecord } from '../domain/message-record.ts';
import { ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createSyncGroup } from './sync-group.ts';

const GROUP = { id: 'group-1', name: 'Northwind Leadership Team', mail: 'leaders@example.com' };

const mail = (id: string, address: string, draft = false): MessageRecord => ({
  ...{ id, received: '2026-07-20T10:45:14Z', subject: 'Budget', from: { name: '', address }, to: [], cc: [], folderId: '', flag: '', importance: '' },
  ...{ categories: [], folder: '', draft, internetMessageId: '', preview: '', attachments: [], linked: [] },
});

const threadOf = (messages: ReadonlyArray<MessageRecord>): ThreadRecord => ({
  ...{ folder: 'budget', conversationIds: ['conversation-1'], file: 'threads/budget/budget.md', attachments: [], inlineImages: [] },
  ...{ messageIds: messages.map((held) => held.id), lastMessage: '2026-07-20T10:45:14Z', messages },
});

// A new thread of a group inbox with one post of yours, in a run where Microsoft does not say who you are.
const writerOfOwnPost = async (texts: Readonly<Record<string, string>>): Promise<ReadonlyArray<string>> => {
  const changes: Change[] = [];
  const sync = createSyncGroup({
    reader: createGroupReaderFake({
      threads: { [GROUP.id]: [{ id: 'thread-1', topic: 'Budget', lastDelivered: '2026-07-20T10:45:14Z', hasAttachments: false }] },
      failCalls: { ownAddresses: { kind: 'transient', message: 'busy' } },
    }),
    ...{ files: createFilesFake({ texts }), logger: createLoggerFake(), progress: createProgressFake(), clock: createClockFake(), kbRoot: 'kb' },
    renderThreadFor: () => async () =>
      ok({ kind: 'rendered', thread: { record: threadOf([mail('p1', 'me@example.com')]), linked: {}, attachments: {}, filesSkipped: [], filesFailed: [] } }),
  });
  const recordChanges = async (rows: ReadonlyArray<Change>): Promise<ReturnType<typeof ok<undefined>>> => {
    changes.push(...rows);
    return ok(undefined);
  };
  await sync({ group: GROUP, maxBytes: 1024, concurrency: 1, dryRun: false, recordChanges });
  return changes.map((change) => change.who);
};

describe('who wrote a post when Microsoft does not say who you are', () => {
  const STATE = 'kb/Mailbox/.sync-state.json';

  it('is you, when the mailbox of the copy holds your address, whatever its case', async () => {
    expect(await writerOfOwnPost({ [STATE]: serializeMailboxState({ ...emptyMailboxState(), ownAddresses: ['Me@Example.com'] }) })).toEqual(['me']);
  });

  it('is another person, when the address held is not the one of the post', async () => {
    expect(await writerOfOwnPost({ [STATE]: serializeMailboxState({ ...emptyMailboxState(), ownAddresses: ['jane@example.com'] }) })).toEqual(['other']);
  });

  for (const [what, texts] of [
    ['no mailbox', {}],
    ['a mailbox state that is not JSON', { [STATE]: 'nope {' }],
    ['a mailbox that never learned it', { [STATE]: serializeMailboxState(emptyMailboxState()) }],
  ] as const) {
    it(`is not told with ${what} in the copy`, async () => {
      expect(await writerOfOwnPost(texts)).toEqual(['unknown']);
    });
  }
});

describe('who wrote a mail while no address of yours is known', () => {
  const who = (messages: ReadonlyArray<MessageRecord>): ReadonlyArray<string> =>
    threadChanges({ sourceKind: 'mailbox', source: 'Mailbox', root: 'Mailbox', folders: true }, 'thread', undefined, threadOf(messages), []).map((change) => change.who);

  it('is not told, and a draft is still yours', () => {
    expect([who([mail('m1', 'me@example.com')]), who([mail('m1', 'me@example.com', true)]), who([mail('m1', '', true), mail('m2', 'jane@example.com')])]).toEqual([
      ['unknown'],
      ['me'],
      ['unknown'],
    ]);
  });
});
