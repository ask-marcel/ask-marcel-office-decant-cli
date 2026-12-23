import type { Change, ChangeWhat, ChangeWho } from './change-row.ts';
import type { ThreadRecord } from './mail-state.ts';
import type { MessageRecord } from './message-record.ts';
import { draftChanged, mailKey, readChanged, sameMarks } from './message-record.ts';
import { compareText } from './utilities/compare-text.ts';

// The rows of a source of threads: one for each thread a run wrote, keyed by the thread id, which
// does not change when a mail moves, and one for each mail that moved, keyed by its Message-ID. The
// mailbox and a group inbox give them. The contract is `docs/change-file.md`.

// Which source the threads are in, and the folder of its notes relative to the knowledge base. Only
// the mailbox has mail folders: a group inbox gives no folder fields and no mail rows.
export type ThreadSource = {
  readonly sourceKind: 'mailbox' | 'group';
  readonly source: string;
  readonly root: string;
  readonly folders: boolean;
  // The fields of the source that each of its rows carries.
  readonly fields?: Pick<Change, 'groupId'>;
};

export const MAILBOX_SOURCE: ThreadSource = { sourceKind: 'mailbox', source: 'Mailbox', root: 'Mailbox', folders: true };

const sourceOf = (source: ThreadSource): Pick<Change, 'sourceKind' | 'source'> => ({ sourceKind: source.sourceKind, source: source.source });

const notePath = (source: ThreadSource, record: ThreadRecord): string => `${source.root}/${record.file}`;

// The folder of the newest mail, which is where a reader finds the thread now.
const folderOf = (record: ThreadRecord | undefined): string | null => record?.messages?.at(-1)?.folder ?? null;

const foldersOf = (source: ThreadSource, folder: string | null, previous: string | null): Pick<Change, 'folder' | 'previousFolder'> =>
  source.folders ? { folder, previousFolder: previous } : {};

type Pair = { readonly before: MessageRecord; readonly after: MessageRecord };

const free = (candidate: MessageRecord, pairs: ReadonlyArray<Pair>): boolean => !pairs.some((pair) => pair.before === candidate);

// One mail on both sides: the same Graph id first. Then a mail with a new Graph id after a move pairs
// by its Message-ID with a mail of before that no other pair took: a mail you sent to yourself has
// two copies with one Message-ID, and neither of them moved.
const pairsOf = (before: ReadonlyArray<MessageRecord>, after: ReadonlyArray<MessageRecord>): ReadonlyArray<Pair> => {
  const same = after.flatMap((held) => {
    const earlier = before.find((candidate) => candidate.id === held.id);
    return earlier === undefined ? [] : [{ before: earlier, after: held }];
  });
  return after
    .filter((held) => mailKey(held) !== '' && !same.some((pair) => pair.after === held))
    .reduce<ReadonlyArray<Pair>>((pairs, held) => {
      const earlier = before.find((candidate) => free(candidate, pairs) && mailKey(candidate) === mailKey(held));
      return earlier === undefined ? pairs : [...pairs, { before: earlier, after: held }];
    }, same);
};

// Compared as a set, the way a sweep compares them: Graph owes no order to the categories.
const sameCategories = (left: MessageRecord, right: MessageRecord): boolean =>
  sameMarks({ ...left, folderId: '', flag: '', importance: '' }, { ...right, folderId: '', flag: '', importance: '' });

// A mail in a different folder, with a Message-ID to key its own row by. A folder that got a new name
// moves no mail, and stays a change of the thread.
const moved = ({ before, after }: Pair): boolean => before.folderId !== after.folderId && mailKey(after) !== '';

// What a mail can change besides its text, in a fixed order.
const MARKED: ReadonlyArray<readonly [ChangeWhat, (pair: Pair) => boolean]> = [
  ['folder', ({ before, after }) => before.folderId !== after.folderId || before.folder !== after.folder],
  ['flag', ({ before, after }) => before.flag !== after.flag],
  ['category', ({ before, after }) => !sameCategories(before, after)],
  ['importance', ({ before, after }) => before.importance !== after.importance],
  ['read', ({ before, after }) => readChanged(before, after)],
];

// A draft edited, and nothing else changed on it: Graph also changes the time of a draft for a mark.
const edited = (pair: Pair): boolean => draftChanged(pair.before, pair.after) && !MARKED.some(([, changed]) => changed(pair));

// Each change of the thread on one mail or more, in a fixed order. A move has its own row.
const MARKS: ReadonlyArray<readonly [ChangeWhat, (pair: Pair) => boolean]> = [
  ...MARKED.map(([what, changed]) => [what, (pair: Pair) => changed(pair) && !(what === 'folder' && moved(pair))] as const),
  ['draft_body', edited],
];

// You wrote a mail when it is a draft of yours or comes from one of your addresses.
const isMine = (held: MessageRecord, own: ReadonlySet<string>): boolean => held.draft || own.has((held.from?.address ?? '').toLowerCase());

// Who wrote the new mails. With none, only a draft edit is surely yours: Graph does not tell who
// moved, marked, read or deleted a mail. While your addresses are not known, a mail that is no draft can be
// from you or from another person.
const whoWrote = (added: ReadonlyArray<MessageRecord>, what: ReadonlyArray<ChangeWhat>, ownAddresses: ReadonlyArray<string>): ChangeWho => {
  if (added.length === 0) return what.length === 1 && what[0] === 'draft_body' ? 'me' : 'unknown';
  const own = new Set(ownAddresses.map((address) => address.toLowerCase()));
  if (added.every((held) => isMine(held, own))) return 'me';
  return own.size === 0 ? 'unknown' : 'other';
};

const newest = (times: ReadonlyArray<string | undefined>): string | undefined =>
  times
    .filter((time): time is string => (time ?? '') !== '')
    .toSorted(compareText)
    .at(-1);

// The time the newest new mail arrived, or with none, the last time Graph changed a mail that changed.
const whenOf = (added: ReadonlyArray<MessageRecord>, changed: ReadonlyArray<Pair>): string | undefined =>
  added.length > 0 ? newest(added.map((held) => held.received)) : newest(changed.map((pair) => pair.after.modified));

type Diff = {
  readonly what: ReadonlyArray<ChangeWhat>;
  readonly added: ReadonlyArray<MessageRecord>;
  readonly removedIds: ReadonlyArray<string>;
  readonly changed: ReadonlyArray<Pair>;
  readonly moves: ReadonlyArray<Pair>;
};

const diffOf = (before: ThreadRecord | undefined, after: ThreadRecord): Diff => {
  const held = before?.messages ?? [];
  const now = after.messages ?? [];
  const pairs = pairsOf(held, now);
  const knownIds = before?.messageIds ?? [];
  // A thread written before its mails were recorded knows them by id only.
  const added = now.filter((mail) => !knownIds.includes(mail.id) && !pairs.some((pair) => pair.after === mail));
  const removedIds = knownIds.filter((id) => !after.messageIds.includes(id) && !pairs.some((pair) => pair.before.id === id));
  const marks = MARKS.filter(([, changed]) => pairs.some(changed)).map(([what]) => what);
  const what: ReadonlyArray<ChangeWhat> = [...(added.length > 0 ? ['new_message' as const] : []), ...(removedIds.length > 0 ? ['removed_message' as const] : []), ...marks];
  const changed = pairs.filter((pair) => MARKS.some(([, test]) => test(pair)));
  return { what, added, removedIds, changed, moves: pairs.filter(moved) };
};

const kindOf = (before: ThreadRecord | undefined, what: ReadonlyArray<ChangeWhat>): Change['kind'] => {
  if (before === undefined) return 'added';
  return what.length === 1 && what[0] === 'folder' ? 'moved' : 'updated';
};

const pathsOf = (source: ThreadSource, before: ThreadRecord | undefined, after: ThreadRecord): Pick<Change, 'path' | 'previousPath'> => ({
  path: notePath(source, after),
  ...(before === undefined || before.file === after.file ? {} : { previousPath: notePath(source, before) }),
});

// The row of one mail that moved: the folder before and after, under the key it keeps.
const moveOf = (threadId: string, { before, after }: Pair, paths: Pick<Change, 'path' | 'previousPath'>): Change => ({
  ...sourceOf(MAILBOX_SOURCE),
  key: mailKey(after),
  kind: 'moved',
  what: ['folder'],
  who: 'unknown',
  when: newest([after.modified]),
  ...paths,
  threadId,
  messageId: after.id,
  folder: after.folder,
  previousFolder: before.folder,
});

// The rows of a thread written: one for the thread when the write changed something besides a move,
// then one for each mail that moved. None when the write changed none of its mails.
export const threadChanges = (
  source: ThreadSource,
  threadId: string,
  before: ThreadRecord | undefined,
  after: ThreadRecord,
  ownAddresses: ReadonlyArray<string>
): ReadonlyArray<Change> => {
  const { what, added, removedIds, changed, moves } = diffOf(before, after);
  const paths = pathsOf(source, before, after);
  const folder = folderOf(after);
  const previous = folderOf(before);
  const thread: ReadonlyArray<Change> =
    what.length === 0
      ? []
      : [
          {
            ...sourceOf(source),
            key: threadId,
            kind: kindOf(before, what),
            what,
            who: whoWrote(added, what, ownAddresses),
            when: whenOf(added, changed),
            ...paths,
            threadId,
            ...source.fields,
            newMessageIds: added.map((held) => held.id),
            removedMessageIds: removedIds,
            ...foldersOf(source, folder, before !== undefined && previous !== folder ? previous : null),
          },
        ];
  return source.folders ? [...thread, ...moves.map((pair) => moveOf(threadId, pair, paths))] : thread;
};

// The row of a thread whose mails are all gone, with where its note went under the archive.
export const threadRemoved = (source: ThreadSource, threadId: string, before: ThreadRecord, archivePath: string | undefined): Change => ({
  ...sourceOf(source),
  key: threadId,
  kind: 'removed',
  what: ['removed_message'],
  who: 'unknown',
  path: notePath(source, before),
  ...(archivePath === undefined ? {} : { archivePath }),
  threadId,
  ...source.fields,
  newMessageIds: [],
  removedMessageIds: before.messageIds,
  ...foldersOf(source, folderOf(before), null),
});
