import { relative as pathBetween } from 'node:path/posix';
import type { DocumentStamp } from '../domain/kb-document.ts';
import { inReceivedOrder } from '../domain/mail-message.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { messageRecordOf } from '../domain/message-record.ts';
import { quotedWordsOf } from '../domain/quoted-part.ts';
import type { MessageRecord } from '../domain/message-record.ts';
import { inKeyOrder } from '../domain/mail-state.ts';
import type { AttachmentRecord, LinkedRecord, ThreadRecord } from '../domain/mail-state.ts';
import { renderFrontMatter } from '../domain/front-matter.ts';
import type { Result } from '../domain/result.ts';
import { isBusy, isBusyKind } from '../domain/retry-policy.ts';
import { err, ok } from '../domain/result.ts';
import { participantsOf, renderThread, threadTitle } from '../domain/thread.ts';
import { bareSubject } from '../domain/thread-subject.ts';
import { threadFolderName } from '../domain/thread-folder.ts';
import type { ThreadId } from '../domain/thread-id.ts';
import { FILE_SLUG_LIMIT, FOLDER_SLUG_LIMIT, slugify } from '../domain/thread-slug.ts';
import { dayIn } from '../domain/zoned-day.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import type { ThreadPart } from '../domain/thread.ts';
import type { LinkAddress } from '../domain/refused-link.ts';
import type { ReportEntry } from '../domain/report.ts';
import type { AttachmentOutcome, ConvertAttachment, ConvertAttachmentInput } from './convert-attachment.ts';
import { ATTACHMENTS_FOLDER, attachmentsOf } from './thread-files.ts';
import type { AttachmentTally, MessageFile, PicturesOfRun } from './thread-files.ts';
import { rewriteBodies, writeCards } from './thread-documents.ts';
import type { ConvertFile, ConvertFileInput, ConvertOutcome } from './convert-file.ts';
import { linkedFiles, writeLinkCards } from './thread-links.ts';
import type { AttachedCopy, LinkedTally } from './thread-links.ts';
import type { Clock } from './ports/clock.ts';
import type { DriveReader } from './ports/drive-reader.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { MailReaderError, ThreadReader } from './ports/mail-reader.ts';
import type { Progress } from './ports/progress.ts';

export type RenderThreadDeps = {
  readonly reader: ThreadReader;
  readonly drive: DriveReader;
  readonly files: Files;
  readonly convertAttachment: ConvertAttachment;
  readonly convertFile: ConvertFile;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly mailboxRoot: string;
  // What the front matter calls the source this thread came from. The mailbox is one name and every
  // group inbox is another, and a reader sorting a vault by source needs them told apart.
  readonly sourceName: string;
  // The zone a thread's day is counted in. Config for the run rather than per conversation, since
  // every folder in one vault must be dated the same way or two runs would disagree.
  readonly timezone: string;
  // Where the file being read is named, beside the conversation's own row on the counter.
  readonly progress: Progress;
  // How long a path may be as ask-marcel-office-sync writes it. Absent, names are not cut for length.
  readonly pathBudget?: number;
  // The knowledge base, whose `_archive/` takes a linked document that a version nobody can read replaces.
  readonly kbRoot?: string;
};

export type RenderThreadInput = {
  readonly threadId: string;
  // What the conversation goes by on the counter, so the file it is reading shows on its own row.
  readonly label: string;
  // Every Graph conversation this thread was assembled from. More than one when Graph opened a
  // second conversation for the same exchange, which it does when an external party replies from
  // outside Exchange. They are rendered as one document, because they are one exchange.
  readonly conversationIds: ReadonlyArray<string>;
  readonly root: string;
  // The folder this thread was already filed under, empty when it has never been filed. Reused
  // verbatim rather than recomputed, so a change to the naming rules cannot move a folder that is
  // already written and already linked to.
  readonly folder: string;
  // The note's path from the mailbox root, as the thread was last written: absent or empty for a
  // thread never written. Kept like the folder, so the note of a thread whose first message is gone
  // keeps its name.
  readonly file?: string;
  // The name each file a message carried was written under, and every file the thread's folder held,
  // as the thread was last written: a file keeps its name, and a new one takes none that is on disk.
  readonly names?: Readonly<Record<string, string>>;
  readonly held?: ReadonlyArray<string>;
  // The name each linked document was written under, by the item it is at the source, and the version
  // each was pulled at: one the source still has at that version is kept as it was.
  readonly links?: Readonly<Record<string, string>>;
  readonly linkedVersions?: Readonly<Record<string, string>>;
  readonly maxBytes: number;
  // Files already pulled from SharePoint by an earlier thread, so one link is fetched once.
  readonly linked: Readonly<Record<string, LinkedRecord>>;
  // The attachment store as earlier threads left it, keyed by content address. Consulted before
  // converting for the files this thread already holds, since each thread keeps its own copy, and for
  // the pictures the whole mailbox shares. The render hands back the records it used or added, which
  // the run folds in by key, so the index in `_meta` names every file the mailbox holds.
  readonly attachments: Readonly<Record<string, AttachmentRecord>>;
  // The name of each mail folder by its id, so each message says where it sits. Absent for a group
  // inbox, which has no folders.
  readonly folders?: Readonly<Record<string, string>>;
};

export type RenderedThread = {
  readonly record: ThreadRecord;
  readonly linked: Readonly<Record<string, LinkedRecord>>;
  readonly attachments: Readonly<Record<string, AttachmentRecord>>;
  readonly filesSkipped: ReadonlyArray<ReportEntry>;
  readonly filesFailed: ReadonlyArray<ReportEntry>;
  // Where in the thread's folder this write could not read what the thread held. What sits under them
  // stays: a file the thread held may be there still. Absent when the write read everything.
  readonly unread?: ReadonlyArray<string>;
  // Microsoft was busy when it was asked for the list of the files or links of a message. Absent when not.
  readonly listBusy?: true;
  // The list of the files or links of a message was refused, for any reason: the cards of before were not looked at.
  readonly unlisted?: true;
  // The linked files the source refused for themselves. Absent when there was none.
  readonly refusedLinks?: ReadonlyArray<LinkAddress>;
};

export type RenderThreadOutcome = { readonly kind: 'rendered'; readonly thread: RenderedThread } | { readonly kind: 'empty' };

export type RenderThread = (input: RenderThreadInput) => Promise<Result<RenderThreadOutcome, MailReaderError>>;

// Whether Microsoft is busy or does not answer, for the whole thread or for a file of it.
export const busyThread = (rendered: Result<RenderThreadOutcome, MailReaderError>): boolean => {
  if (!rendered.ok) return isBusyKind(rendered.error.kind);
  if (rendered.value.kind !== 'rendered') return false;
  const { filesFailed, listBusy } = rendered.value.thread;
  return listBusy === true || filesFailed.some((file) => isBusy(file.reason));
};

const bodiesOf = async (deps: RenderThreadDeps, messages: ReadonlyArray<MailMessage>): Promise<Result<ReadonlyArray<ThreadPart>, MailReaderError>> => {
  const parts: ThreadPart[] = [];
  for (const message of messages) {
    const body = await deps.reader.messageMarkdown(message.id);
    if (!body.ok) return err(body.error);
    parts.push({ message, body: body.value });
  }
  return ok(parts);
};

// The conversation a thread is rooted in, named the same way wherever it is named. A merged thread
// lists every conversation it was assembled from under `conversation_id`; this points at the one it
// began as. Written once because the head and every document the thread writes both carry it, and
// two copies of the expression drift.
const sourceOf = (input: RenderThreadInput): string => `conversation ${input.conversationIds[0] ?? ''}`;

const stampFor = (deps: RenderThreadDeps, input: RenderThreadInput, first: MailMessage, last: MailMessage): DocumentStamp => ({
  source: sourceOf(input),
  site: deps.sourceName,
  library: deps.sourceName,
  path: threadTitle(first.subject),
  lastModified: last.received,
  modifiedBy: last.from?.name,
  syncedAt: deps.clock.nowIso(),
});

const threadHeader = (
  input: RenderThreadInput,
  parts: ReadonlyArray<ThreadPart>,
  first: MailMessage,
  last: MailMessage,
  syncedAt: string,
  sourceName: string,
  relative: string,
  attachments: ReadonlyArray<string>,
  inlineImages: ReadonlyArray<string>,
  linked: ReadonlyArray<string>,
  zone: string
): string =>
  renderFrontMatter([
    // What the thread IS, and what its folder is named after. `conversation_id` stays for a Graph
    // round trip; it is not what anything is keyed on, since Graph reassigns it when an external
    // party replies from outside Exchange.
    ['thread_id', input.threadId],
    ['root_message_id', input.root],
    ['conversation_id', input.conversationIds],
    ['source', sourceOf(input)],
    ['site', sourceName],
    // Where this document is, said by the document. Every path below is relative to the folder it
    // sits in, which is exactly what a thread pasted into a context window no longer has: without
    // this line nothing in the file can be resolved once it leaves the disk, and the thread cannot
    // be traced back to where it came from. Relative to the mailbox root, the way the drive-side
    // documents name themselves.
    ['path', relative],
    ['subject', threadTitle(first.subject)],
    ['participants', participantsOf(parts)],
    ['first_message', first.received],
    ['last_message', last.received],
    // The zone the folder's day and every heading's time are told in.
    ['timezone', zone],
    ['message_count', parts.length],
    ['synced_at', syncedAt],
    ['attachments', attachments],
    ['inline_images', inlineImages],
    ['linked_files', linked],
  ]);

// The pictures a run converts into the shared store are known to every thread it writes, so threads
// written side by side convert a new one once.
export const createRenderThread = (deps: RenderThreadDeps): RenderThread => {
  const pictures: PicturesOfRun = new Map();
  return async (input) => {
    const held = await messagesOf(deps, input.conversationIds);
    if (!held.ok) return held;
    const alive = inReceivedOrder(held.value.filter((message) => !message.isDeleted));
    const first = alive[0];
    if (first === undefined) return ok({ kind: 'empty' });
    // Asked once, not twice: a list with a first element has a last one, so testing both said the
    // same thing in two ways and neither way could be wrong on its own. `first` stands in for the
    // case the compiler insists on and nothing can reach.
    const last = alive[alive.length - 1] ?? first;
    const parts = await bodiesOf(deps, alive);
    if (!parts.ok) return parts;
    return writeThread({ ...deps, pictures }, input, parts.value, first, last);
  };
};

// Every conversation the thread was assembled from, read in turn and written as one document. Graph
// opens a second conversation for one exchange when an external party replies from outside Exchange;
// rendering those apart would have each overwrite the other, since they share a file.
const messagesOf = async (deps: RenderThreadDeps, conversationIds: ReadonlyArray<string>): Promise<Result<ReadonlyArray<MailMessage>, MailReaderError>> => {
  const held: MailMessage[] = [];
  for (const conversationId of conversationIds) {
    const found = await deps.reader.conversation(conversationId);
    if (!found.ok) return found;
    held.push(...found.value);
  }
  return ok(held);
};

// Where a thread lives, settled once from its FIRST message and never recomputed. The day sorts,
// the id identifies, the slug reads. A reply arriving two years later appends to the document and
// leaves the folder alone, which is what stops the old file being stranded with nothing pointing at
// it: the previous layout filed a thread under its LATEST message, so every reply wrote it
// somewhere new and left the copy before it behind.
type ThreadPlace = { readonly folder: string; readonly relative: string; readonly here: string };

const placeOf = (deps: RenderThreadDeps, input: RenderThreadInput, first: MailMessage): ThreadPlace => {
  const bare = bareSubject(first.subject);
  const named = threadFolderName(dayIn(first.received, deps.timezone), input.threadId as ThreadId, slugify(bare, FOLDER_SLUG_LIMIT));
  const folder = input.folder.length === 0 ? String(named) : input.folder;
  const relative = input.file === undefined || input.file.length === 0 ? `threads/${folder}/${slugify(bare, FILE_SLUG_LIMIT)}.md` : input.file;
  return { folder, relative, here: `${deps.mailboxRoot}/threads/${folder}` };
};

// Each file is named on the conversation's row as it is converted: a thread carrying a dozen
// attachments takes minutes, and a row that never changes looks like a run that stopped. A picture
// is kept and nothing reads it, so its row says it is saved.
const announced = async (deps: RenderThreadDeps, label: string, converting: ConvertAttachmentInput): Promise<AttachmentOutcome> => {
  const kept = converting.attachment.contentType.startsWith('image/');
  deps.progress.detail(label, `${kept ? 'saving' : 'reading'} ${converting.attachment.name}`);
  return deps.convertAttachment(converting);
};

// The same for a document a message links to, named as the drive has it.
const announcedLink = async (deps: RenderThreadDeps, label: string, converting: ConvertFileInput): Promise<ConvertOutcome> => {
  deps.progress.detail(label, `reading ${converting.item.name}`);
  return deps.convertFile(converting);
};

// The files a message carried, by the names the sender gave them. A picture shown in the body is part
// of the message rather than something sent with it, so it is not one of them.
const carriedNames = (files: ReadonlyArray<MessageFile>): ReadonlyArray<string> => files.filter((file) => file.picture === undefined).map((file) => file.attachment.name);

// The documents a message linked to, each once however often the message names it.
const linkedNames = (referenced: LinkedTally['referenced'], messageId: string): ReadonlyArray<string> => [
  ...new Set(referenced.filter((entry) => entry.messageId === messageId).map((entry) => entry.link.name)),
];

const messageRecords = (
  input: RenderThreadInput,
  parts: ReadonlyArray<ThreadPart>,
  byMessage: Readonly<Record<string, ReadonlyArray<MessageFile>>>,
  referenced: LinkedTally['referenced']
): ReadonlyArray<MessageRecord> =>
  parts.map((part) => ({
    ...messageRecordOf(part.message, {
      folder: input.folders?.[part.message.folderId ?? ''] ?? '',
      attachments: carriedNames(byMessage[part.message.id] ?? []),
      linked: linkedNames(referenced, part.message.id),
    }),
    // Counted on the body as the note gives it, so 0 is a message whose section has no marker.
    quotedWords: quotedWordsOf(part.body),
  }));

// What the thread's own folder holds of what this write produced, each once and in a fixed order, so
// a write that produced the same files leaves the state as it was. A picture shown in a body lives in
// the store the whole mailbox shares, and is no file of the thread's.
const heldIn = (here: string, paths: ReadonlyArray<string>): ReadonlyArray<string> => [...new Set(paths.filter((path) => path.startsWith(`${here}/`)))].toSorted(compareText);

// The files this write's messages carried, which a linked document can be the same as. A picture shown
// in a body is no file a document is.
const carriedFiles = (byMessage: AttachmentTally['byMessage']): ReadonlyArray<AttachedCopy> =>
  Object.values(byMessage).flatMap((files) =>
    files.flatMap((file) => (file.hash === undefined || file.picture !== undefined ? [] : [{ name: file.attachment.name, hash: file.hash, card: `${file.asName}.md` }]))
  );

const writeThread = async (
  deps: RenderThreadDeps & { readonly pictures: PicturesOfRun },
  input: RenderThreadInput,
  parts: ReadonlyArray<ThreadPart>,
  first: MailMessage,
  last: MailMessage
): Promise<Result<RenderThreadOutcome, MailReaderError>> => {
  const place = placeOf(deps, input, first);
  const relative = place.relative;
  const stamp = stampFor(deps, input, first, last);
  const reading = { ...deps, convertAttachment: (converting: ConvertAttachmentInput): Promise<AttachmentOutcome> => announced(deps, input.label, converting) };
  const filePlace = {
    here: place.here,
    mailboxRoot: deps.mailboxRoot,
    maxBytes: input.maxBytes,
    stored: input.attachments,
    names: input.names,
    held: input.held,
    pathBudget: deps.pathBudget,
  };
  const attachments = await attachmentsOf(reading, filePlace, parts, stamp);
  const following = {
    ...deps,
    archive: deps.kbRoot === undefined ? undefined : { ...deps, kbRoot: deps.kbRoot },
    convertFile: (converting: ConvertFileInput): Promise<ConvertOutcome> => announcedLink(deps, input.label, converting),
  };
  const followed = await linkedFiles(following, { here: place.here, maxBytes: input.maxBytes, carried: carriedFiles(attachments.byMessage) }, parts, {
    links: input.links,
    held: input.held,
    versions: input.linkedVersions,
  });
  // Everything the thread carried sits inside the thread's own folder, so every reference below is
  // relative to `here` and stays within the directory a reader already has open.
  const here = place.here;
  const cards = `${here}/${ATTACHMENTS_FOLDER}`;
  const bodies = rewriteBodies(here, cards, parts, attachments.byMessage);
  const shown = new Set([...bodies.pictures, ...attachments.media]);
  // The head cites the thread's OWN cards, not the store three levels up, so a reader follows a
  // path that stays inside the folder they already opened.
  const carded = await writeCards(deps, { threadId: input.threadId, here, folder: cards, held: input.held }, parts, attachments.byMessage);
  const { cards: linkCards, links } = await writeLinkCards(deps, input.threadId, place.here, followed, input.held);
  // A file that failed by itself is not named a second time for its card.
  const cardsFailed = carded.failed.filter((card) => !attachments.failed.some((file) => file.path === card.path));
  const attachmentRefs = carded.paths.map((path) => pathBetween(here, path));
  const inlineRefs = bodies.pictures.map((path) => pathBetween(here, path));
  // Linked files are written from the thread's own folder, exactly as attachments are: both climb out
  // of it to a store the whole mailbox shares, and a reader follows either one the same way.
  const linkedRefs = links.paths.map((path) => pathBetween(here, path));
  const header = threadHeader(input, parts, first, last, stamp.syncedAt, deps.sourceName, relative, attachmentRefs, inlineRefs, linkedRefs, deps.timezone);
  const written = await deps.files.writeText(
    `${deps.mailboxRoot}/${relative}`,
    `${header}\n\n${renderThread({ subject: first.subject, parts: bodies.parts, folders: input.folders }, deps.timezone)}\n`
  );
  if (!written.ok) return err({ kind: 'permanent', message: written.error.message });
  // Named with the conversation they arrived in: two threads can each carry an `image002.wmz`, and
  // a report listing the bare name twice tells the reader nothing about which is which.
  const inThread = (entries: ReadonlyArray<ReportEntry>): ReadonlyArray<ReportEntry> =>
    entries.map((entry) => ({ ...entry, path: `${relative}: ${entry.path}`, place: relative, item: entry.path }));
  return ok({
    kind: 'rendered',
    thread: {
      record: {
        folder: place.folder,
        conversationIds: input.conversationIds,
        file: relative,
        messageIds: parts.map((part) => part.message.id),
        lastMessage: last.received,
        attachments: attachments.paths.filter((path) => !shown.has(path)),
        inlineImages: bodies.pictures,
        files: heldIn(here, [...attachments.paths, ...carded.paths, ...links.paths, ...linkCards]),
        names: inKeyOrder(attachments.names),
        links: inKeyOrder(links.names),
        linkedVersions: inKeyOrder(links.versions),
        subject: first.subject,
        firstMessage: first.received,
        lastFrom: last.from?.name ?? '',
        messages: messageRecords(input, bodies.parts, attachments.byMessage, links.referenced),
      },
      linked: links.linked,
      attachments: attachments.store,
      filesSkipped: inThread([...attachments.skipped, ...links.skipped]),
      filesFailed: inThread([...attachments.failed, ...cardsFailed, ...links.failed]),
      unread: [...attachments.unread, ...links.unread],
      ...(attachments.unlisted.length + links.unlisted.length > 0 ? { unlisted: true as const } : {}),
      ...([...attachments.unlisted, ...links.unlisted].some(isBusyKind) ? { listBusy: true as const } : {}),
      ...(links.refused.length === 0 ? {} : { refusedLinks: links.refused }),
    },
  });
};
