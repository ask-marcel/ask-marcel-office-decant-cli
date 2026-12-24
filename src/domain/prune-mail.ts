import type { Change } from './change-row.ts';
import type { MailboxState, ThreadRecord } from './mail-state.ts';
import { filesOf, storesWithout, withoutThread } from './mail-state.ts';
import type { MessageRecord } from './message-record.ts';
import { keepKey } from './prune-rule.ts';
import type { UnitFacts } from './prune-rule.ts';
import { knownIds } from './well-known-folders.ts';

// One unit a prune can delete: what decides it, the note a reader knows it by (relative to the
// knowledge base), every file it holds, the row a prune writes for it, and what its age moment is.
export type PruneUnit = { readonly facts: UnitFacts; readonly note: string; readonly files: ReadonlyArray<string>; readonly row: Change; readonly ageLabel: string };

// Graph's flag of a follow-up that is not done yet.
const OPEN_FLAG = 'flagged';

const sameName = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();

const keepFolderOf = (messages: ReadonlyArray<MessageRecord>, keepFolders: ReadonlyArray<string>): string | undefined =>
  keepFolders.find((folder) => messages.some((message) => sameName(message.folder, folder)));

// Why a thread is live: an open follow-up flag, an unsent draft, a message in a keep folder. A draft in
// the trash or the junk folder (`binned`, by id) was put away, so it does not keep the thread. A draft
// whose folder ask-marcel-office-sync does not know as one of those keeps it.
const liveReason = (messages: ReadonlyArray<MessageRecord>, keepFolders: ReadonlyArray<string>, binned: ReadonlySet<string>): string | undefined => {
  if (messages.some((message) => message.flag === OPEN_FLAG)) return 'open follow-up flag';
  if (messages.some((message) => message.draft && !binned.has(message.folderId))) return 'unsent draft';
  const folder = keepFolderOf(messages, keepFolders);
  return folder === undefined ? undefined : `in keep folder ${folder}`;
};

// A thread written before its messages were kept says nothing of its flags or drafts, and a thread
// queued for a write or owed another try is not settled: a mail of today can wait for that write, and the
// record knows only the old ones. Each of them stays.
const factsOf = (state: MailboxState, threadId: string, record: ThreadRecord, keepFolders: ReadonlyArray<string>): UnitFacts => {
  const key = keepKey('mailbox', 'Mailbox', threadId);
  if (record.messages === undefined || state.pending.includes(threadId) || state.retry[threadId] !== undefined) return { key, unknown: 'state not known' };
  const age = record.lastMessage.length > 0 ? { age: record.lastMessage, activity: record.lastMessage } : {};
  return { key, ...age, live: liveReason(record.messages, keepFolders, knownIds(state.wellKnown)) };
};

// The row of a pruned thread: the note before the delete, and no time, since no change at the source
// caused it.
const rowOf = (threadId: string, record: ThreadRecord): Change => ({
  sourceKind: 'mailbox',
  source: 'Mailbox',
  key: threadId,
  kind: 'pruned',
  what: [],
  who: 'unknown',
  path: `Mailbox/${record.file}`,
  threadId,
});

// Every thread of the mailbox as a unit: its note and the files of its folder. `root` is the folder of
// the mailbox.
export const mailUnits = (state: MailboxState, root: string, keepFolders: ReadonlyArray<string>): ReadonlyArray<PruneUnit> =>
  Object.entries(state.threads).map(([threadId, record]) => ({
    facts: factsOf(state, threadId, record, keepFolders),
    note: `Mailbox/${record.file}`,
    files: [`${root}/${record.file}`, ...filesOf(record)],
    row: rowOf(threadId, record),
    ageLabel: 'last message',
  }));

// The pictures shown in the bodies of the pruned threads that no thread left in the state shows: the
// mailbox and a group inbox each keep their pictures in one `_inline` folder.
export const unusedPictures = (left: Pick<MailboxState, 'threads'>, pruned: ReadonlyArray<ThreadRecord>): ReadonlyArray<string> => {
  const used = new Set(Object.values(left.threads).flatMap((record) => record.inlineImages));
  return [...new Set(pruned.flatMap((record) => record.inlineImages))].filter((path) => !used.has(path));
};

// The state without the pruned threads, the conversations that fed them, and the stored records of
// their files.
export const withoutThreads = (state: MailboxState, threadIds: ReadonlyArray<string>): MailboxState =>
  Object.entries(state.threads)
    .filter(([threadId]) => threadIds.includes(threadId))
    .reduce((carried, [threadId, record]) => {
      const gone = withoutThread(carried, threadId);
      return { ...gone, ...storesWithout(gone, filesOf(record)) };
    }, state);
