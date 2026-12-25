import type { LinkAddress } from '../domain/refused-link.ts';
import { folderRoles } from '../domain/folder-role.ts';
import { PICTURES_BROUGHT } from '../domain/brought-pictures.ts';
import { NOTHING_TO_MEND } from '../domain/mended-notes.ts';
import type { MailFolder } from '../domain/mail-folder.ts';
import { askFirstOf, inTurn, stillWaiting } from '../domain/ask-first.ts';
import { inReceivedOrder } from '../domain/mail-message.ts';
import type { MailDeltaPage, MailMessage } from '../domain/mail-message.ts';
import { marksOf } from '../domain/message-record.ts';
import { INDEX_FILE } from '../domain/index-page.ts';
import { attachmentRows, linkRows, mailboxIndexPage, messageRows, renderJsonl, threadRows } from '../domain/mail-meta.ts';
import { rootMessageId } from '../domain/root-message-id.ts';
import { threadIdOf } from '../domain/thread-id.ts';
import { bareSubject } from '../domain/thread-subject.ts';
import type { AttachmentRecord, LinkedRecord, MailboxState, SweptMarks, ThreadRecord } from '../domain/mail-state.ts';
import { WELL_KNOWN_FOLDERS, unknownFolders, withWellKnown } from '../domain/well-known-folders.ts';
import {
  MAILBOX_ID,
  MAILBOX_NAME,
  abandonedNow,
  emptyMailboxState,
  filesOf,
  folderNames,
  marksChanged,
  needsRender,
  parseMailboxState,
  renamedFolders,
  retriedThreads,
  serializeMailboxState,
  storesWithout,
  conversationsInThread,
  threadOfConversation,
  threadsHolding,
  threadsInFolders,
  threadsOfOlderForm,
  withAttachment,
  withConversation,
  withFolderCursor,
  withLinked,
  withPending,
  failedThread,
  outOfTries,
  owedFile,
  spentFiles,
  threadsLeft,
  withRetry,
  withOwnAddresses,
  withThread,
  withUnsweptFolders,
  withoutFolder,
  withoutCursors,
  withoutRetry,
  withoutThread,
  keptTitles,
  withTitles,
  filesOfThread,
} from '../domain/mail-state.ts';
import { searchRemark } from '../domain/lost-mail.ts';
import { joinedUnresolved, notFoundIn, unresolvedNotes, withUnresolved } from '../domain/unresolved-mail.ts';
import { widens } from '../domain/sync-window.ts';
import { prunedAway, reachingBack } from '../domain/prune-mark.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { saveStateWith } from './paced-states.ts';
import type { SaveState, SavesState } from './paced-states.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { Progress } from './ports/progress.ts';
import type { MailReader, MailReaderError } from './ports/mail-reader.ts';
import { refusedStep } from './refused-step.ts';
import type { StepError } from './ports/step-error.ts';
import type { Clock } from './ports/clock.ts';
import { FILTERED_CEILING } from './filtered-ceiling.ts';
import { expiredCursor, notFound } from './graph-status.ts';
import { inPool } from './in-pool.ts';
import { tried } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import { busyThread } from './render-thread.ts';
import { createBusyStreak } from './busy-streak.ts';
import { folderTree } from './mail-folder-tree.ts';
import type { FolderTree } from './mail-folder-tree.ts';
import { searchLostMail } from './search-lost-mail.ts';
import type { Searched } from './search-lost-mail.ts';
import type { RenderThread, RenderedThread } from './render-thread.ts';
import { folderFor, threadFoldersOn, writtenBefore } from './thread-folders.ts';
import type { FoldersOnDisk } from './thread-folders.ts';
import type { WriteDown } from './put-aside.ts';
import { NO_MESSAGE_LEFT, threadAside, writtenAgain } from './thread-aside.ts';
import { dayOfRun, isBusyKind } from '../domain/retry-policy.ts';
import { withGaveUp } from '../domain/report.ts';
import { recordAll } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';
import type { Repairs } from './repairs.ts';
import { markAfter } from '../domain/repair-mark.ts';
import type { ReportEntry } from '../domain/report.ts';
import type { RunNotes, RunSummary, SourceRun } from './sync-site.ts';
import { writeReport } from './sync-site.ts';
import { askRefusedLinks, linkingThreads } from './refused-links.ts';
import type { RefusedLinks, RefusedLinksDeps } from './refused-links.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import type { Change } from '../domain/change-row.ts';
import { MAILBOX_SOURCE, threadChanges, threadRemoved } from '../domain/mail-changes.ts';

// The kind of this source, in the run it answers with and in its dry run.
const KIND = 'mailbox' as const;

export const MAIL_STATE_FILE = '.sync-state.json';

export { FILTERED_CEILING } from './filtered-ceiling.ts';

export type SyncMailboxDeps = {
  // How the state is saved after each item. Absent, it is written each time.
  readonly saveState?: SaveState;
  // How the one try a day of an item out of tries is made. Absent, it is made like any other.
  readonly lastTries?: LastTries;
  readonly reader: MailReader;
  readonly files: Files;
  readonly renderThread: RenderThread;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly progress: Progress;
  readonly kbRoot: string;
  // The zone the knowledge base counts its days in, which the index page lists each thread under.
  readonly timezone: string;
  // Where the files of a thread put aside whole that would not move are written down, once its note
  // has, so a later run moves them. Absent, such a file is only logged.
  readonly writeDown?: WriteDown;
  // What asks again for the linked files that the source refused. Absent, none is.
  readonly refusedLinks?: RefusedLinksDeps;
  // Which notes a one-time repair writes again, and which texts of them are safe. Absent, none.
  readonly repairs?: Repairs;
};

export type SyncMailboxInput = RunFiles & {
  readonly maxBytes: number;
  readonly dryRun: boolean;
  // How many conversations to render at once. Attachments are stored under a name fixed by their
  // content, so a window of conversations writes without racing; the store threads through as each
  // window's results fold onto it in order, saved once per window.
  readonly concurrency: number;
  // Only conversations touched on or after this day are written. Applied to what the sweep
  // returned rather than to the sweep itself: Outlook's delta does not narrow by date.
  readonly since?: string;
};

export type SyncMailbox = (input: SyncMailboxInput) => Promise<Result<SourceRun, StepError>>;

const EMPTY: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

const mailboxRoot = (kbRoot: string): string => `${kbRoot}/Mailbox`;

const relativeTo = (kbRoot: string, path: string): string => (path.startsWith(`${kbRoot}/`) ? path.slice(kbRoot.length + 1) : path);

// Written from the state the run folded, not from what it happened to render. An ordinary run
// touches three conversations out of thousands, so an index built from those would say the mailbox
// holds three threads and drop every other line on every incremental run.
//
// A failed write is logged rather than fatal, for the same reason the report's is: the documents
// themselves already landed, and an index can be rebuilt from them.
const writeIndexes = async (deps: SyncMailboxDeps, input: SyncMailboxInput, state: MailboxState): Promise<void> => {
  if (!input.dryRun) await writeMailIndexes(deps, state);
};

// While the id of the trash is not known, no role is given: a mail that lies in it would be said to have
// none, which reads as not deleted. The state can hold roles all the same, when it lost the id.
const rolesToldBy = (state: MailboxState): MailboxState => (state.wellKnown?.deletedItems === undefined ? { ...state, folderRoles: undefined } : state);

// The index pages of the mailbox, drawn whole from a state: a sync and a prune write them alike.
export const writeMailIndexes = async (deps: Pick<SyncMailboxDeps, 'files' | 'logger' | 'kbRoot' | 'timezone'>, state: MailboxState): Promise<void> => {
  const root = `${mailboxRoot(deps.kbRoot)}/_meta`;
  const files = [
    { path: `${root}/threads.jsonl`, body: renderJsonl(threadRows(state)) },
    { path: `${root}/messages.jsonl`, body: renderJsonl(messageRows(rolesToldBy(state), deps.timezone)) },
    { path: `${root}/attachments.jsonl`, body: renderJsonl(attachmentRows(state)) },
    { path: `${root}/links.jsonl`, body: renderJsonl(linkRows(state)) },
    { path: `${mailboxRoot(deps.kbRoot)}/${INDEX_FILE}`, body: mailboxIndexPage(state, deps.timezone) },
  ];
  for (const file of files) {
    const written = await deps.files.writeText(file.path, file.body);
    if (!written.ok) deps.logger.warn('index.failed', { path: file.path, cause: written.error.kind });
  }
};

export const mailStatePath = (kbRoot: string): string => `${mailboxRoot(kbRoot)}/${MAIL_STATE_FILE}`;

export const loadMailboxState = async (files: Files, path: string, logger: Logger): Promise<MailboxState> => {
  const text = await files.readText(path);
  if (!text.ok) return { ...emptyMailboxState(), ...PICTURES_BROUGHT, ...NOTHING_TO_MEND };
  const parsed = parseJson(text.value);
  if (!parsed.ok) return unusable(logger, parsed.error.kind);
  const state = parseMailboxState(parsed.value);
  return state.ok ? state.value : unusable(logger, state.error.kind);
};

const unusable = (logger: Logger, cause: string): MailboxState => {
  logger.warn('mail-state.unusable', { cause });
  return { ...emptyMailboxState(), ...PICTURES_BROUGHT, ...NOTHING_TO_MEND };
};

const save = async (deps: SavesState, path: string, state: MailboxState, dryRun: boolean): Promise<Result<void, StepError>> => {
  if (dryRun) return ok(undefined);
  const written = await saveStateWith(deps, path, () => serializeMailboxState(state));
  return written.ok ? ok(undefined) : { ok: false, error: { step: 'saveMailState', cause: written.error.kind, message: written.error.message } };
};

type Swept = { readonly state: MailboxState; readonly messages: ReadonlyArray<MailMessage> };

// The two counters that run before anything is written: a first run reads the whole mailbox a page at
// a time and then reads one header for every conversation in it, minutes against a blank screen.
const SWEEPING = `${MAILBOX_NAME}, reading folders`;
const RESOLVING = `${MAILBOX_NAME}, new conversations`;

const messagesRead = (count: number): string => (count === 1 ? '1 message read' : `${count} messages read`);

// Outlook keeps a few generations of a folder's sync state, and expires a cursor older than those.
// Every read from a saved cursor that is not saved in turn, a dry run's or an interrupted run's, moves
// those generations on, so a cursor can expire between two runs that did nothing wrong.
// A cursor Outlook has expired is worth nothing, and nothing but reading the folder from the start
// brings the folder back. What is already filed stays as it is: a conversation is written again only
// when it holds a message the state has not seen, so the cost is the read, not the writing.
// `followed` says the read went on from the saved cursor, so the day was not sent again.
type Opened = { readonly page: MailDeltaPage; readonly followed: boolean };

const opened = (page: Result<MailDeltaPage, MailReaderError>, followed: boolean): Result<Opened, MailReaderError> => (page.ok ? ok({ page: page.value, followed }) : page);

const firstPage = async (deps: SyncMailboxDeps, folder: MailFolder, cursor: string | undefined, since: string | undefined): Promise<Result<Opened, MailReaderError>> => {
  if (cursor === undefined) return opened(await deps.reader.folderDelta(folder.id, since), false);
  const resumed = await deps.reader.deltaFrom(cursor);
  if (resumed.ok || !expiredCursor(resumed.error)) return opened(resumed, true);
  deps.logger.warn('mail.cursor-expired', { folderId: folder.id });
  return opened(await deps.reader.folderDelta(folder.id, since), false);
};

// What reading a folder to the end of its delta brought back. `filtered` counts what a cursor taken
// under a day has returned, and is absent for a cursor that reaches everything.
type FolderRead = { readonly messages: ReadonlyArray<MailMessage>; readonly deltaLink?: string; readonly filtered?: number };

const pagedOut = async (deps: SyncMailboxDeps, folder: MailFolder, first: MailDeltaPage): Promise<Result<FolderRead, MailReaderError>> => {
  const messages: MailMessage[] = [...first.messages];
  const seen = new Set<string>();
  let page = first;
  while (page.nextLink !== undefined && !seen.has(page.nextLink)) {
    seen.add(page.nextLink);
    const next = await deps.reader.deltaFrom(page.nextLink);
    if (!next.ok) return next;
    messages.push(...next.value.messages);
    deps.progress.detail(folder.name, messagesRead(messages.length));
    page = next.value;
  }
  return ok({ messages, deltaLink: page.deltaLink });
};

// What the cursor had returned before this read: nothing yet for a sweep from a day, the count kept
// with a cursor taken under one, and no count at all for a read that reaches everything.
const countBefore = (followed: boolean, kept: number | undefined, since: string | undefined): number | undefined => {
  if (followed) return kept;
  return since === undefined ? undefined : 0;
};

const counted = (before: number | undefined, messages: ReadonlyArray<MailMessage>): number | undefined =>
  before === undefined ? undefined : before + messages.filter((message) => !message.isDeleted).length;

// The whole folder, after a read under a day that returned too much to trust. What that read said was
// removed is kept: only a cursor reports a removal, and the whole read starts from none.
const readWhole = async (deps: SyncMailboxDeps, folder: MailFolder, removed: ReadonlyArray<MailMessage>): Promise<Result<FolderRead, MailReaderError>> => {
  deps.logger.info('mail.filter-outgrown', { folderId: folder.id });
  const first = await deps.reader.folderDelta(folder.id);
  if (!first.ok) return first;
  const whole = await pagedOut(deps, folder, first.value);
  return whole.ok ? ok({ messages: [...removed, ...whole.value.messages], deltaLink: whole.value.deltaLink }) : whole;
};

const readFolder = async (
  deps: SyncMailboxDeps,
  folder: MailFolder,
  known: MailboxState['folders'][string] | undefined,
  since: string | undefined
): Promise<Result<FolderRead, MailReaderError>> => {
  const first = await firstPage(deps, folder, known?.deltaLink, since);
  if (!first.ok) return first;
  const read = await pagedOut(deps, folder, first.value.page);
  if (!read.ok) return read;
  const filtered = counted(countBefore(first.value.followed, known?.filtered, since), read.value.messages);
  if (filtered === undefined || filtered < FILTERED_CEILING) return ok({ ...read.value, filtered });
  return readWhole(
    deps,
    folder,
    read.value.messages.filter((message) => message.isDeleted)
  );
};

const sweepFolder = async (deps: SyncMailboxDeps, state: MailboxState, folder: MailFolder, since: string | undefined): Promise<Result<Swept, MailReaderError>> => {
  const read = await readFolder(deps, folder, state.folders[folder.id], since);
  if (!read.ok) return read;
  return ok({ state: withFolderCursor(state, folder.id, folder.name, read.value.deltaLink, read.value.filtered), messages: read.value.messages });
};

// `messageIds` is oldest first. `subject` is the oldest message's, which is what the thread's document is
// titled after. `marks` is how each message the sweep returned is marked now, to compare with what its
// thread was written with.
type Conversation = {
  readonly id: string;
  readonly messageIds: ReadonlyArray<string>;
  readonly last: string;
  readonly subject: string;
  readonly marks: ReadonlyArray<SweptMarks>;
  // An open follow-up flag or an unsent draft among its messages: a cause to bring a pruned thread back.
  readonly live: boolean;
  // Those of its messages that Microsoft did not find when the run before asked.
  readonly notFound?: ReadonlyArray<string>;
};

// Ordered rather than compared in place. `inReceivedOrder` already settles a tie by message id, so
// the same sweep always names the same oldest message, and it is the ordering the thread's own
// document is written in, so the two cannot disagree about which message came first.
const conversationOf = (id: string, first: MailMessage, rest: ReadonlyArray<MailMessage>): Conversation => {
  const ordered = inReceivedOrder([first, ...rest]);
  const earliest = ordered[0] ?? first;
  return {
    id,
    messageIds: ordered.map((message) => message.id),
    last: (ordered[ordered.length - 1] ?? first).received,
    subject: earliest.subject,
    marks: ordered.map((message) => ({ id: message.id, ...marksOf(message), isRead: message.isRead, modified: message.modified })),
    live: ordered.some((message) => message.flag === 'flagged' || message.isDraft === true),
  };
};

const conversationsOf = (messages: ReadonlyArray<MailMessage>, since: string | undefined): ReadonlyArray<Conversation> => {
  // The first message of each conversation is held apart from the rest so the group is non-empty by
  // construction. Carrying a plain array instead would need a guard against emptiness that nothing
  // can reach, and an unreachable guard is dead code wearing a safety belt.
  const grouped = new Map<string, { readonly first: MailMessage; readonly rest: MailMessage[] }>();
  for (const message of messages) {
    if (message.conversationId.length === 0) continue;
    if (since !== undefined && message.received < since) continue;
    const held = grouped.get(message.conversationId);
    if (held === undefined) grouped.set(message.conversationId, { first: message, rest: [] });
    else held.rest.push(message);
  }
  return [...grouped.entries()].map(([id, held]) => conversationOf(id, held.first, held.rest)).sort((left, right) => compareText(left.last, right.last));
};

// One header read per conversation the run has never resolved, and never again for that one. The
// oldest message SWEPT is read rather than the thread's true oldest, and that is enough: every
// reply carries the same root, so any held message answers alike. It must not be the newest, since
// `list-conversation-messages` spans every folder and an unsent draft carries a newer time than any
// real message and no `References` at all.
const resolveThreads = async (deps: SyncMailboxDeps, state: MailboxState, conversations: ReadonlyArray<Conversation>): Promise<MailboxState> => {
  const unresolved = conversations.filter((conversation) => threadOfConversation(state, conversation.id) === undefined);
  deps.progress.start(unresolved.length, RESOLVING);
  let current = state;
  let notAsked = state;
  let busy: Busy = { inARow: 0, reason: '' };
  for (const conversation of unresolved) {
    const shown = readable(bareSubject(conversation.subject));
    deps.progress.begin(shown);
    if (busy.inARow < BUSY_IN_A_ROW) {
      const answer = await resolveThread(deps, current, conversation);
      current = answer.state;
      busy = answer.busy === undefined ? { inARow: 0, reason: '' } : { inARow: busy.inARow + 1, reason: answer.busy };
    } else notAsked = keptUnresolved(notAsked, conversation, busy.reason);
    deps.progress.step(shown);
  }
  deps.progress.done();
  const kept = { ...notAsked.unresolved, ...current.unresolved };
  return Object.keys(kept).length === 0 ? current : { ...current, unresolved: kept };
};

// How many conversations in a row a busy Microsoft, or a sign-in that ended, may refuse before the rest of
// the run asks for no more: each such read costs its waits. The ones not asked for are kept, and they come
// first among the kept ones of the next run. A refusal for the conversation itself, as one of no access,
// says nothing of the others and does not count.
const BUSY_IN_A_ROW = 3;

type Busy = { readonly inARow: number; readonly reason: string };

type Resolving = { readonly state: MailboxState; readonly busy?: string };

const refusesAll = (error: MailReaderError): boolean => isBusyKind(error.kind) || error.kind === 'auth';

const keptUnresolved = (state: MailboxState, conversation: Conversation, reason: string): MailboxState =>
  withUnresolved(state, conversation.id, {
    messageIds: conversation.messageIds,
    last: conversation.last,
    subject: conversation.subject,
    live: conversation.live,
    reason,
    ...notFoundIn(conversation.notFound ?? []),
  });

// A conversation whose headers are refused is kept: without its root it cannot be filed, since the root
// names a folder that is never renamed, and a conversation Exchange split off could never join it. A
// message that is not found is passed over for the next one, and is gone when the next run does not find it
// either: Microsoft can say so one time of a message that is there. A conversation with none left is let
// go: a message that only moved comes back from its new folder under a new id.
const resolveThread = async (deps: SyncMailboxDeps, state: MailboxState, conversation: Conversation): Promise<Resolving> => {
  const before = new Set(conversation.notFound);
  let left = conversation;
  for (const messageId of conversation.messageIds) {
    const headers = await deps.reader.messageHeaders(messageId);
    if (headers.ok) {
      const root = rootMessageId(headers.value, messageId);
      return { state: withConversation(state, conversation.id, { threadId: threadIdOf(root), root }) };
    }
    deps.logger.warn('thread.unresolved', { conversationId: conversation.id, cause: headers.error.kind });
    if (!notFound(headers.error)) {
      const kept = keptUnresolved(state, left, headers.error.message);
      return refusesAll(headers.error) ? { state: kept, busy: headers.error.message } : { state: kept };
    }
    left = before.has(messageId) ? withoutMessage(left, messageId) : { ...left, notFound: [...(left.notFound ?? []), messageId] };
  }
  return { state: left.messageIds.length === 0 ? state : keptUnresolved(state, left, 'Microsoft 365 did not find the message') };
};

const withoutMessage = (conversation: Conversation, messageId: string): Conversation => ({
  ...conversation,
  messageIds: conversation.messageIds.filter((id) => id !== messageId),
  notFound: conversation.notFound?.filter((id) => id !== messageId),
});

// The conversations an earlier run could not resolve, to ask for again, without the messages this sweep
// says were removed. They come after the new ones: a conversation refused on every day does not keep a new
// one from its turn. One the sweep brought again is asked for with what it brought and what was kept: the
// sweep can bring an old message of it alone, which says nothing of a flag or a day of the others. One
// before the kept day, or that a prune would delete now, is let go.
const askedAgain = (state: MailboxState, dirty: ReadonlyArray<Conversation>, found: Found, since: string | undefined): ReadonlyArray<Conversation> => {
  const removed = new Set(found.messages.filter((message) => message.isDeleted).map((message) => message.id));
  const kept = Object.entries(state.unresolved ?? {}).map(([id, entry]) => ({
    ...entry,
    id,
    messageIds: entry.messageIds.filter((messageId) => !removed.has(messageId)),
    marks: [],
  }));
  const inReach = kept.filter((entry) => entry.messageIds.length > 0 && !(since !== undefined && entry.last < since) && !prunedAway(state.prunedBefore, entry.last, entry.live));
  const swept = new Map(dirty.map((conversation) => [conversation.id, conversation]));
  const merged = inReach.map((entry) => {
    const now = swept.get(entry.id);
    if (now === undefined) return entry;
    return { ...now, ...joinedUnresolved(entry, { ...now, subject: entry.subject, reason: '' }) };
  });
  const taken = new Set(merged.map((entry) => entry.id));
  return [...dirty.filter((conversation) => !taken.has(conversation.id)), ...merged];
};

// The cursors are saved once every folder has been swept, never one at a time: a cursor means "you
// have seen everything up to here", so storing one before its messages are queued would lose them
// for good. A sweep stopped halfway therefore costs a full re-sweep, which is the safe direction.
const queueWork = async (
  deps: SyncMailboxDeps,
  input: SyncMailboxInput,
  state: MailboxState,
  statePath: string,
  opened: ReadonlyArray<string>
): Promise<Result<Searched, StepError>> => {
  if (state.pending.length > 0) {
    deps.logger.info('mail.resuming', { pending: state.pending.length });
    return ok({ state: withPending(state, [...new Set([...state.pending, ...opened])]), refused: [] });
  }
  const folders = await folderTree(deps, state);
  if (!folders.ok) return refusedStep('listFolders', folders.error);
  const addressed = await wellKnownRead(deps, await ownAddressesRead(deps, state), folders.value);
  const reached = withUnsweptFolders(sweptFrom(deps, addressed, input.since), folders.value.unswept);
  // Before the sweep, so what it finds is kept in the state when this run stops, and the sweep that
  // follows asks for it. The day it read from is kept with it: a later run that reaches further back then
  // reads each folder again, also when this run stops before its end.
  const saveSearch = async (kept: MailboxState): Promise<Result<void, StepError>> => save(deps, statePath, { ...kept, since: input.since }, false);
  const searched = input.dryRun
    ? ok<Searched>({ state: reached, refused: [] })
    : await searchLostMail(
        deps,
        {
          folders: folders.value.swept,
          unlisted: folders.value.unlisted,
          listed: folders.value.refused.length === 0,
          since: input.since,
          save: saveSearch,
        },
        reached
      );
  if (!searched.ok) return searched;
  const named = searched.value.state;
  deps.progress.start(folders.value.swept.length, SWEEPING);
  const swept = await sweepFolders(deps, named, folders.value, input.since);
  deps.progress.done();
  if (!swept.ok) return refusedStep('sweepFolder', swept.error);
  const waiting = askFirstOf({ mail: swept.value.waiting, inside: folders.value.waiting });
  if (swept.value.ended !== undefined) return endedSweep(deps, input, { ...named, askFirst: waiting.askFirst }, statePath, swept.value.ended);
  // A folder renamed at the source changes the line under every message in it, and no delta says so:
  // renaming a folder changes none of its messages. A note an older ask-marcel-office-sync wrote is not in the form
  // this one writes, and no message says so either.
  const renamed = threadsInFolders(swept.value.state, renamedFolders(folderNames(state), folderNames(swept.value.state)));
  const older = threadsOfOlderForm(swept.value.state);
  // A message deleted, or moved out of a folder, comes back as its id alone. Its thread is written
  // again from what the mailbox holds now: without it, or with it in the folder it moved to.
  const removed = threadsHolding(
    swept.value.state,
    swept.value.messages.filter((message) => message.isDeleted).map((message) => message.id)
  );
  const queued = await finishQueue(deps, input, { ...swept.value.state, since: input.since, askFirst: waiting.askFirst }, statePath, {
    messages: swept.value.messages,
    extra: [...renamed, ...older, ...opened],
    removed,
  });
  return queued.ok ? ok({ ...searched.value, state: queued.value, refused: [...folders.value.refused, ...searched.value.refused, ...swept.value.refused] }) : queued;
};

// No folder answered. The folders that were not asked for are kept all the same, for the next run to begin with.
const endedSweep = async (deps: SyncMailboxDeps, input: SyncMailboxInput, state: MailboxState, statePath: string, error: MailReaderError): Promise<Result<never, StepError>> => {
  const saved = await save(deps, statePath, state, input.dryRun || state.askFirst === undefined);
  return saved.ok ? refusedStep('sweepFolder', error) : saved;
};

// The addresses the mailbox sends from, read again on every sweep. A failed read keeps the ones held
// before: they only tell sent mail from received in the message index, which every run writes again.
const ownAddressesRead = async (deps: SyncMailboxDeps, state: MailboxState): Promise<MailboxState> => {
  const own = await deps.reader.ownAddresses();
  if (own.ok) return withOwnAddresses(state, own.value);
  deps.logger.warn('mail.owner-unread', { cause: own.error.kind });
  return state;
};

// The ids of the trash and the junk folder, asked for only while the state does not hold them: the id
// of a folder does not change. An empty folder names none, and a failed read leaves it to the next run.
const wellKnownRead = async (deps: SyncMailboxDeps, state: MailboxState, tree: FolderTree): Promise<MailboxState> => {
  let current = state;
  let answered = true;
  for (const key of unknownFolders(state.wellKnown)) {
    const id = await deps.reader.wellKnownFolderId(WELL_KNOWN_FOLDERS[key]);
    if (!id.ok) deps.logger.warn('mail.well-known-unread', { wellKnown: WELL_KNOWN_FOLDERS[key], cause: id.error.kind });
    answered = answered && id.ok;
    if (id.ok && id.value !== undefined) current = withWellKnown(current, key, id.value);
  }
  return withRoles(current, answered, tree);
};

// The roles of the folders follow from the two ids. Without the id of the trash there are none to find,
// and with the junk unread, a first run finds none either: a folder that nobody could name is not a folder
// with no role. After that the junk held before stays; the trash is always as the walk finds it now.
// A folder that no list named, because one was refused, keeps the role it had.
const withRoles = (state: MailboxState, answered: boolean, { parents, unlisted }: FolderTree): MailboxState => {
  if (state.wellKnown?.deletedItems === undefined) return state;
  const found = folderRoles(state.wellKnown, parents);
  if (!answered && state.folderRoles === undefined) return state;
  const held = Object.entries(state.folderRoles ?? {}).filter(([id, role]) => unlisted.has(id) || (!answered && role === 'junk'));
  return { ...state, folderRoles: { ...Object.fromEntries(held), ...found } };
};

// `refused` is one line for each folder that was refused or not asked for, and `waiting` the folders not asked
// for. `ended` says that no folder answered: the mailbox itself is refused, and the run says it one time.
type SweptFolders = Swept & { readonly refused: ReadonlyArray<ReportEntry>; readonly waiting: ReadonlyArray<string>; readonly ended?: MailReaderError };

const folderRefused = (folder: string, reason: string): ReportEntry => ({ path: `folder ${folder}`, reason: `its new mail was not read, and the next run asks again: ${reason}` });

// A folder that is refused keeps its cursor, so the next run reads what this one missed. A mail that moved
// there is not lost meanwhile: its thread is written from the whole conversation, whatever the folder.
const passedOver = (state: MailboxState, folder: MailFolder): MailboxState => {
  const known = state.folders[folder.id];
  return withFolderCursor(state, folder.id, folder.name, known?.deltaLink, known?.filtered);
};

type Sweeping = Swept & { readonly refused: ReadonlyArray<ReportEntry>; readonly answered: boolean; readonly first?: MailReaderError };

const answeredBy = (carried: Sweeping, { state, messages }: Swept): Sweeping => ({ ...carried, state, messages: [...carried.messages, ...messages], answered: true });

// A folder that no list of this run named, and that is gone, was deleted since: that is no failure.
const refusedBy = (deps: SyncMailboxDeps, carried: Sweeping, folder: MailFolder, error: MailReaderError, unlisted: boolean): Sweeping => {
  if (unlisted && notFound(error)) return { ...carried, state: withoutFolder(carried.state, folder.id) };
  deps.logger.warn('mail.folder-refused', { folderId: folder.id, cause: error.kind });
  return {
    ...carried,
    state: passedOver(carried.state, folder),
    refused: [...carried.refused, folderRefused(folder.name, error.message)],
    first: carried.first ?? error,
  };
};

const sweptBy = ({ answered, first, ...done }: Sweeping, waiting: ReadonlyArray<string>): SweptFolders => ({
  ...done,
  waiting,
  ...(answered || first === undefined ? {} : { ended: first }),
});

// A folder that is refused costs only itself. When Microsoft is busy for a few folders in a row, the others are
// not asked for, and the next run begins with them.
const sweepFolders = async (deps: SyncMailboxDeps, state: MailboxState, tree: FolderTree, since: string | undefined): Promise<Result<SweptFolders, MailReaderError>> => {
  const streak = createBusyStreak();
  const passed: string[] = [];
  const before = state.askFirst?.mail ?? [];
  let current: Sweeping = { state, messages: [], refused: [], answered: false };
  for (const folder of inTurn(tree.swept, before)) {
    deps.progress.begin(folder.name);
    const over = streak.over();
    const swept = over === undefined ? await sweepFolder(deps, current.state, folder, since) : err(over);
    if (!swept.ok && swept.error.kind === 'auth') return swept;
    deps.progress.step(folder.name);
    if (over !== undefined) passed.push(folder.id);
    streak.heard(swept.ok ? undefined : swept.error);
    current = swept.ok ? answeredBy(current, swept.value) : refusedBy(deps, current, folder, swept.error, tree.unlisted.has(folder.id));
  }
  return ok(sweptBy(current, stillWaiting(before, tree.swept, passed, tree.refused.length > 0)));
};

// A day earlier than the one the cursors were taken under: what they passed over never comes back
// through them, so every folder is swept from the start. What is already filed stays as it is, since
// a conversation is written again only when it holds a message the state has not seen.
const sweptFrom = (deps: SyncMailboxDeps, state: MailboxState, since: string | undefined): MailboxState => {
  const reached = reachingBack(state, { [state.source.id]: state.since }, since);
  if (!widens(state.since, since)) return reached;
  deps.logger.info('mail.widened', { from: state.since, to: since ?? 'all' });
  return withoutCursors(reached);
};

// What the sweep brought back, the threads to write again whatever it brought, and the threads that
// held a message it says was removed. A removal is news even for a thread out of tries: the write it
// brings may find nothing left, which puts the thread aside.
type Found = { readonly messages: ReadonlyArray<MailMessage>; readonly extra: ReadonlyArray<string>; readonly removed: ReadonlyArray<string> };

// Whether a thread already in the knowledge base holds this conversation.
const recorded = (state: MailboxState, conversationId: string): boolean => {
  const belongs = threadOfConversation(state, conversationId);
  return belongs !== undefined && state.threads[belongs.threadId] !== undefined;
};

// A message of a thread already in the knowledge base counts whatever its day, whether it was marked
// since the thread was written or came back under a new id, which is how Graph reports a message
// moved to another folder: the day narrows which conversations come in, not what happens to one
// already in.
// A conversation the state does not hold, whose last message is before the day of the last prune and
// that nothing keeps live, is one a prune deleted or would delete now: a whole read does not bring it
// back. A new message, an open flag or a draft does.
const dirtyOf = (state: MailboxState, messages: ReadonlyArray<MailMessage>, since: string | undefined): ReadonlyArray<Conversation> => {
  const fresh = conversationsOf(messages, since).filter(
    (conversation) =>
      needsRender(state, conversation.id, conversation.messageIds) && (recorded(state, conversation.id) || !prunedAway(state.prunedBefore, conversation.last, conversation.live))
  );
  const taken = new Set(fresh.map((conversation) => conversation.id));
  const changed = (conversation: Conversation): boolean => needsRender(state, conversation.id, conversation.messageIds) || marksChanged(state, conversation.id, conversation.marks);
  const held = conversationsOf(messages, undefined).filter((conversation) => !taken.has(conversation.id) && recorded(state, conversation.id) && changed(conversation));
  return [...fresh, ...held];
};

const finishQueue = async (deps: SyncMailboxDeps, input: SyncMailboxInput, state: MailboxState, statePath: string, found: Found): Promise<Result<MailboxState, StepError>> => {
  const dirty = askedAgain(state, dirtyOf(state, found.messages, input.since), found, input.since);
  deps.logger.info('mail.enumerated', { messages: found.messages.length, conversations: conversationsOf(found.messages, input.since).length, queued: dirty.length });
  // Each kept conversation is asked for here, so what is kept after this is only what is refused now.
  const resolved = await resolveThreads(deps, { ...state, unresolved: undefined }, dirty);
  const triedOut = (threadId: string): boolean => outOfTries(resolved.retry[threadId]);
  const extra = [...found.extra, ...found.removed].filter((threadId) => !triedOut(threadId));
  const swept = [...new Set([...threadsToRender(resolved, dirty), ...extra])];
  // A thread out of tries that held a removed message is written once more, keeping its count: the
  // write may find nothing left, which puts it aside, and a write that fails again leaves it given up.
  const onceMore = found.removed.filter((threadId) => triedOut(threadId) && !swept.includes(threadId));
  const fresh = [...swept, ...onceMore];
  const titles = { ...recordedTitles(resolved, [...extra, ...onceMore]), ...titlesOf(resolved, dirty) };
  const queued = withTitles(withPending(cleared(resolved, swept), [...fresh, ...retriedThreads(resolved.retry, fresh, dayOfRun(deps.clock.nowIso()))]), titles);
  const saved = await save(deps, statePath, queued, input.dryRun);
  return saved.ok ? ok(queued) : saved;
};

// The subject a thread was written with, for a thread queued without a conversation the sweep found.
const recordedTitles = (state: MailboxState, threadIds: ReadonlyArray<string>): Readonly<Record<string, string>> =>
  Object.fromEntries(
    threadIds.flatMap((threadId) => {
      const subject = state.threads[threadId]?.subject;
      return subject === undefined ? [] : [[threadId, bareSubject(subject)] as const];
    })
  );

// The subject each queued thread goes by, bare of the markers a reply adds, the way the thread's
// document is titled. A conversation left unresolved is queued under no thread, so it names none.
const titlesOf = (state: MailboxState, dirty: ReadonlyArray<Conversation>): Readonly<Record<string, string>> =>
  Object.fromEntries(
    dirty.flatMap((conversation) => {
      const belongs = threadOfConversation(state, conversation.id);
      return belongs === undefined ? [] : [[belongs.threadId, bareSubject(conversation.subject)] as const];
    })
  );

const FROM_EARLIER = 'a conversation from an earlier run';
const NO_SUBJECT = '(no subject)';

// A subject as the reader sees it: one left empty says so.
const readable = (subject: string): string => (subject.length > 0 ? subject : NO_SUBJECT);

// A conversation is named for the reader by the subject kept for it, or by `fallback` when it was
// queued before subjects were kept and has none in hand.
const named = (titles: Readonly<Record<string, string>>, threadId: string, fallback: string): string => {
  const title = titles[threadId];
  return title === undefined ? fallback : readable(title);
};

// On the counter, one with no subject kept is named for what it is.
const shownAs = (titles: Readonly<Record<string, string>>, threadId: string): string => named(titles, threadId, FROM_EARLIER);

// In the report it keeps its id instead: the report lists several side by side, and the id is what
// tells them apart where "a conversation from an earlier run" would not.
const reportedAs = (titles: Readonly<Record<string, string>>, threadId: string): string => `thread ${named(titles, threadId, threadId)}`;

// A thread the sweep queued for itself is written from the messages the mailbox holds now, so what an
// earlier run remembered about it is settled either way and goes with the queueing.
const cleared = (state: MailboxState, fresh: ReadonlyArray<string>): MailboxState => fresh.reduce(withoutRetry, state);

// The queue holds THREADS, not conversations, and the grouping happens here rather than inside the
// window. Two conversations of one merged thread arriving in the same window would each decide the
// thread was new, each mint a folder for it, and each write a document holding only its own half:
// the second would overwrite the first, and `needsRender` would answer false for both from then on.
// A conversation left unresolved has no thread to be rendered into; the next sweep asks for it again.
const threadsToRender = (state: MailboxState, dirty: ReadonlyArray<Conversation>): ReadonlyArray<string> => {
  const threadIds = dirty.flatMap((conversation) => {
    const belongs = threadOfConversation(state, conversation.id);
    return belongs === undefined ? [] : [belongs.threadId];
  });
  return [...new Set(threadIds)];
};

type Rendered = {
  readonly apply: (state: MailboxState) => MailboxState;
  readonly counted: Partial<RunSummary>;
  readonly notes: Partial<RunNotes>;
  // The rows of the change file for this thread, absent when the write changed none of its mails.
  readonly changes?: ReadonlyArray<Change>;
  // Not asked for in this run: nothing changed, so nothing is saved for it.
  readonly left?: true;
  // Set when the thread was written: the linked files the source refused.
  readonly refusedLinks?: ReadonlyArray<LinkAddress>;
};

const NOT_ASKED: Rendered = { apply: (carried) => carried, counted: {}, notes: {}, left: true };

// The render (with its IO) happens now; what it adds to the mailbox state comes back as a function
// so a whole window's results fold onto the state in order, after the parallel renders.
const renderOne = async (deps: SyncMailboxDeps, input: SyncMailboxInput, state: MailboxState, threadId: string, shown: string, onDisk: FoldersOnDisk): Promise<Rendered> => {
  const held = conversationsInThread(state, threadId);
  const first = held[0];
  // A queue naming a thread no conversation points at has nothing to render. It is reachable: the
  // queue outlives a run, so a state file carrying a queue but not the map behind it lands here.
  // Skipping leaves it for the next sweep, where the conversation is resolved again.
  if (first === undefined) return { apply: (carried) => withoutRetry(carried, threadId), counted: { skipped: 1 }, notes: {} };
  const render = async (): ReturnType<RenderThread> =>
    deps.renderThread({
      threadId,
      label: shown,
      conversationIds: held.map((conversation) => conversation.id),
      root: first.root,
      // Empty until a thread has been filed somewhere, and reused verbatim from then on, so a change
      // to the naming rules never moves a folder that is already written and already linked to.
      folder: folderFor(state.threads[threadId], onDisk, threadId),
      ...writtenBefore(state.threads[threadId]),
      maxBytes: input.maxBytes,
      linked: state.linked,
      attachments: state.attachments,
      folders: folderNames(state),
    });
  const rendered = await tried(deps.lastTries, outOfTries(state.retry[threadId]), render, busyThread);
  if (rendered === undefined) return NOT_ASKED;
  if (!rendered.ok) {
    deps.logger.warn('thread.failed', { cause: rendered.error.kind });
    const record = failedThread(state.retry[threadId], rendered.error.message, dayOfRun(deps.clock.nowIso()));
    // The ledger's own list names a thread that has run out of tries, so reporting it here as well
    // would print it twice under headings promising opposite things.
    const notes = outOfTries(record) ? {} : { failed: [{ path: reportedAs(state.titles, threadId), reason: rendered.error.message }] };
    return { apply: (carried) => withRetry(carried, threadId, record), counted: { failed: 1 }, notes };
  }
  if (rendered.value.kind === 'empty') return emptied(deps, state, threadId);
  // What the write before held and this one did not write again: a file of a message gone, or a name
  // an older version gave. The thread no longer holds it, and the kb keeps it under the archive.
  const done = await writtenAgain(deps, { root: mailboxRoot(deps.kbRoot), threadId }, state.threads[threadId], rendered.value.thread, (thread) =>
    owing(deps, state, threadId, thread)
  );
  return {
    ...done,
    changes: threadChanges(MAILBOX_SOURCE, threadId, state.threads[threadId], rendered.value.thread.record, state.ownAddresses),
    refusedLinks: rendered.value.thread.refusedLinks ?? [],
  };
};

// A thread whose messages are all gone. One written before goes under the archive whole and leaves
// the state, with the conversations that fed it; one never written left nothing to put aside.
const emptied = async (deps: SyncMailboxDeps, state: MailboxState, threadId: string): Promise<Rendered> => {
  const known = state.threads[threadId];
  if (known === undefined) return { apply: (carried) => withoutRetry(carried, threadId), counted: { skipped: 1 }, notes: {} };
  const aside = await threadAside(deps, mailboxRoot(deps.kbRoot), threadId, known, NO_MESSAGE_LEFT);
  if (!aside.moved) return stuckAside(deps, state, threadId, known.file, aside.reason);
  const apply = (carried: MailboxState): MailboxState => {
    const gone = withoutThread(carried, threadId);
    return { ...gone, ...storesWithout(gone, filesOf(known)) };
  };
  const change = threadRemoved(MAILBOX_SOURCE, threadId, known, aside.to === undefined ? undefined : relativeTo(deps.kbRoot, aside.to));
  return { apply, counted: { archived: 1 }, notes: { archived: [aside.entry] }, changes: [change] };
};

// A thread whose note would not move keeps its record and is tried again on the next run, three times
// in all, the way a thread that could not be written is.
const stuckAside = (deps: SyncMailboxDeps, state: MailboxState, threadId: string, file: string, reason: string): Rendered => {
  const record = failedThread(state.retry[threadId], reason, dayOfRun(deps.clock.nowIso()));
  const notes = outOfTries(record) ? {} : { failed: [{ path: file, reason }] };
  return { apply: (carried) => withRetry(carried, threadId, record), counted: { failed: 1 }, notes };
};

// The thread landed; one of the files it carried did not. Nothing narrower than the thread can bring
// that file back, because the folder cursors moved on when its messages were swept and only the queue
// reaches it now, so the thread is remembered as owing and rendered whole again next run. Writing it
// twice costs the conversions of the files that already worked, which are content-addressed and land
// on the same paths, and the document itself has to be rewritten anyway to carry the recovered file's
// card.
//
// At the cap the record goes rather than staying, unless a file of it can still arrive, which is the opposite of what a thread that never
// rendered at all does. A thread that never rendered leaves nothing in `kb/`, so the report is the
// only place it exists; this one leaves an attachment card in its own folder carrying the reason,
// which no later run can take away. So the files are named once, as files, and the ledger lets go.
const owing = (
  deps: SyncMailboxDeps,
  state: MailboxState,
  threadId: string,
  thread: RenderedThread
): { readonly apply: (state: MailboxState) => MailboxState; readonly counted: Partial<RunSummary>; readonly notes: Partial<RunNotes> } => {
  const counted = { converted: 1, skipped: thread.filesSkipped.length, failed: thread.filesFailed.length };
  // The file this thread is still worth coming back for, or nothing: either it carried none, or it has
  // run out of tries on files that no later try can bring.
  const owed = owedFile(state.retry[threadId], thread.filesFailed, dayOfRun(deps.clock.nowIso()), state.threads[threadId]?.spent);
  const spent = spentFiles(state.threads[threadId]?.spent, thread.filesFailed, owed);
  const apply = (carried: MailboxState): MailboxState => {
    const recorded = recordThread(carried, threadId, {
      ...thread,
      record: {
        ...thread.record,
        ...spent,
        ...(owed === undefined ? {} : markAfter(filesOfThread(mailboxRoot(deps.kbRoot), thread.record), deps.repairs)),
      },
    });
    if (owed === undefined) return withoutRetry(recorded, threadId);
    return withRetry(recorded, threadId, owed);
  };
  const failed = owed === undefined || outOfTries(owed) ? { givenUp: thread.filesFailed } : { failed: thread.filesFailed };
  return { apply, counted, notes: { skipped: thread.filesSkipped, ...failed } };
};

const recordThread = (
  state: MailboxState,
  threadId: string,
  thread: { readonly record: ThreadRecord; readonly linked: Readonly<Record<string, LinkedRecord>>; readonly attachments: Readonly<Record<string, AttachmentRecord>> }
): MailboxState => {
  const withRecord = withThread(state, threadId, thread.record);
  const withLinks = Object.entries(thread.linked).reduce((carried, [key, record]) => withLinked(carried, key, record), withRecord);
  return Object.entries(thread.attachments).reduce((carried, [hash, record]) => withAttachment(carried, hash, record), withLinks);
};

export const createSyncMailbox =
  (deps: SyncMailboxDeps): SyncMailbox =>
  async (input) => {
    const statePath = mailStatePath(deps.kbRoot);
    const loaded = await loadMailboxState(deps.files, statePath, deps.logger);
    const refusedLinks = await askRefusedLinks(input.dryRun ? undefined : deps.refusedLinks, mailboxRoot(deps.kbRoot), linkingThreads(loaded.threads));
    const queued = await queueWork(deps, input, loaded, statePath, refusedLinks.opened);
    if (!queued.ok) return queued;
    if (input.dryRun) return ok({ id: MAILBOX_ID, kind: KIND, source: MAILBOX_NAME, summary: { ...EMPTY, queued: queued.value.state.pending.length }, notes: NO_NOTES });
    return drainQueue(deps, input, queued.value, statePath, refusedLinks);
  };

// What a window of rendered threads adds to the run's counts.
const tallied = (summary: RunSummary, results: ReadonlyArray<Rendered>): RunSummary =>
  results.reduce(
    (carried, done) => ({
      ...carried,
      converted: carried.converted + (done.counted.converted ?? 0),
      archived: carried.archived + (done.counted.archived ?? 0),
      skipped: carried.skipped + (done.counted.skipped ?? 0),
      failed: carried.failed + (done.counted.failed ?? 0),
    }),
    summary
  );

// What a window of rendered threads adds to the run's notes.
const noted = (notes: RunNotes, results: ReadonlyArray<Rendered>): RunNotes =>
  results.reduce(
    (carried, done) => ({
      skipped: [...carried.skipped, ...(done.notes.skipped ?? [])],
      failed: [...carried.failed, ...(done.notes.failed ?? [])],
      givenUp: [...carried.givenUp, ...(done.notes.givenUp ?? [])],
      archived: [...carried.archived, ...(done.notes.archived ?? [])],
    }),
    notes
  );

// Added to, never replacing: a run reports the files a rendered thread has stopped owing as well as
// the threads the ledger still holds, and the two lists are filled from different places. The files
// stopped owing in this run, and a thread joins the list in the run that gave up on it: those two
// are what the mailbox's own report names.
const abandonedNotes = (notes: RunNotes, before: MailboxState, finished: MailboxState): RunNotes => {
  const named = (entry: { readonly threadId: string; readonly reason: string }): ReportEntry => ({ path: reportedAs(finished.titles, entry.threadId), reason: entry.reason });
  const abandoned = threadsLeft(finished.retry, notes.givenUp);
  const gaveUp = abandonedNow(before.retry, finished.retry, notes.givenUp).map(named);
  return withGaveUp({ ...notes, givenUp: [...notes.givenUp, ...abandoned.map(named)] }, [...notes.givenUp, ...gaveUp]);
};

// The queue without the thread that ended: its first entry only, since a thread queued twice is
// written twice.
const withoutFirst = (pending: ReadonlyArray<string>, threadId: string): ReadonlyArray<string> => {
  const at = pending.indexOf(threadId);
  return at < 0 ? pending : [...pending.slice(0, at), ...pending.slice(at + 1)];
};

// What the one search for lost mail came to, once its conversations are written.
const remarkOf = ({ found, whole }: Pick<Searched, 'found' | 'whole'>, state: MailboxState): { readonly remark?: string } => {
  if (found === undefined) return {};
  const left = found.filter((conversationId) => !recorded(state, conversationId));
  const waiting = left.filter(
    (conversationId) => state.unresolved?.[conversationId] !== undefined || state.retry[threadOfConversation(state, conversationId)?.threadId ?? ''] !== undefined
  );
  return { remark: searchRemark({ found: found.length, filed: found.length - left.length, waiting: waiting.length }, whole === true) };
};

const drainQueue = async (
  deps: SyncMailboxDeps,
  input: SyncMailboxInput,
  { state, found, whole, refused: folders }: Searched,
  statePath: string,
  refusedLinks: RefusedLinks
): Promise<Result<SourceRun, StepError>> => {
  let current = state;
  const refused = [...folders, ...unresolvedNotes(state.unresolved)];
  let summary: RunSummary = { ...EMPTY, failed: refused.length };
  let notes: RunNotes = { ...NO_NOTES, failed: refused };
  let unsaved: Result<never, StepError> | undefined;
  // The queue is saved already, and the run can stop before its first thread ends.
  const opened = await recordAll(input, [], { kind: KIND, source: MAILBOX_NAME, notes });
  if (!opened.ok) return opened;
  const onDisk = await threadFoldersOn(deps.files, mailboxRoot(deps.kbRoot));
  deps.progress.start(current.pending.length, MAILBOX_NAME);
  // A thread leaves the queue when it ends, and the state is saved then: a run stopped part way
  // writes again only the threads that were in progress.
  await inPool(
    current.pending,
    input.concurrency,
    async (threadId) => {
      const shown = shownAs(current.titles, threadId);
      deps.progress.begin(shown);
      const outcome = await renderOne(deps, input, current, threadId, shown, onDisk);
      deps.progress.step(shown);
      return outcome;
    },
    async (threadId, done) => {
      // The row first: a row on disk with no state is given again by the next run, a state with no row
      // never is.
      const advanced = keptTitles(withPending(done.apply(current), withoutFirst(current.pending, threadId)));
      const reported = abandonedNotes(noted(notes, [done]), state, advanced);
      const recorded = await recordAll(input, done.changes ?? [], { kind: KIND, source: MAILBOX_NAME, notes: reported });
      if (!recorded.ok) {
        unsaved = err(recorded.error);
        return false;
      }
      const saved = done.left === true ? ok(undefined) : await save(deps, statePath, advanced, input.dryRun);
      if (!saved.ok) {
        unsaved = saved;
        return false;
      }
      current = advanced;
      if (done.refusedLinks !== undefined) await refusedLinks.note(threadId, done.refusedLinks);
      summary = tallied(summary, [done]);
      notes = noted(notes, [done]);
      return true;
    }
  );
  deps.progress.done();
  if (unsaved !== undefined) return unsaved;
  const finished = { ...current, lastRun: deps.clock.nowIso() };
  const saved = await save(deps, statePath, finished, input.dryRun);
  if (!saved.ok) return saved;
  await writeIndexes(deps, input, finished);
  const withAbandoned = abandonedNotes(notes, state, finished);
  await writeReport(deps, input, mailboxRoot(deps.kbRoot), MAILBOX_NAME, summary, withAbandoned);
  return ok({ id: MAILBOX_ID, kind: KIND, source: MAILBOX_NAME, summary, notes: withAbandoned, ...remarkOf({ found, whole }, finished) });
};
