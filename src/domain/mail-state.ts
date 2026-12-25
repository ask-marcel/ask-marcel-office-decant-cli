import { safeSegment } from './kb-path.ts';
import type { MailFolder } from './mail-folder.ts';
import type { MessageMarks, MessageRecord } from './message-record.ts';
import { draftChanged, parseMessageRecords, readChanged, sameMarks } from './message-record.ts';
import { picturesMarkOf } from './brought-pictures.ts';
import type { PicturesMark } from './brought-pictures.ts';
import { carriedMarkOf } from './mended-notes.ts';
import type { CarriedMark } from './mended-notes.ts';
import { pruneMarkOf } from './prune-mark.ts';
import type { PruneMark } from './prune-mark.ts';
import { againOf, leftOf, markLeft } from './repair-mark.ts';
import type { Again, Mark } from './repair-mark.ts';
import type { Result } from './result.ts';
import { err, ok } from './result.ts';
import { MAX_CONVERSION_ATTEMPTS, askedOn, canPass, dueAgain, lastTriesLast } from './retry-policy.ts';
import { compareText } from './utilities/compare-text.ts';
import { parseFolderRoles } from './folder-role.ts';
import { parseLostMail } from './lost-mail.ts';
import type { LostMailMark } from './lost-mail.ts';
import { parseAskFirst } from './ask-first.ts';
import type { AskFirst } from './ask-first.ts';
import { parseUnresolved } from './unresolved-mail.ts';
import type { UnresolvedMail } from './unresolved-mail.ts';
import type { FolderRoles } from './folder-role.ts';
import { wellKnownOf } from './well-known-folders.ts';
import type { WellKnownFolders } from './well-known-folders.ts';

// What a mailbox run leaves behind: a cursor per folder, what every conversation produced, and the
// files already fetched, so a re-run converts nothing it has seen and a stop loses one thread.
export type ThreadRecord = {
  // The folder the thread was filed under, kept because it is settled once and never recomputed.
  // Recomputing would give the same answer today, but the slug and zone rules that produce it are
  // code: recording the answer is what makes a later change to those rules harmless to threads
  // already written.
  readonly folder: string;
  // Every Graph conversation that fed this thread. More than one when an external party replied
  // from outside Exchange and Graph opened a second conversation for the same exchange.
  readonly conversationIds: ReadonlyArray<string>;
  readonly file: string;
  readonly messageIds: ReadonlyArray<string>;
  readonly lastMessage: string;
  readonly attachments: ReadonlyArray<string>;
  // Kept apart from the attachments because a body shows these where they stood, and a thread that
  // carried a signature logo should not read as a thread that carried a document.
  readonly inlineImages: ReadonlyArray<string>;
  // Every file the thread's folder holds besides its note, as the last write left it: what each
  // attachment produced, each card, and each linked document with its card. What a later write does
  // not write again is what the thread no longer holds. Absent from a thread written before the list
  // was kept, which only its attachments say anything about.
  readonly files?: ReadonlyArray<string>;
  // The name each file a message carried was written under in the thread's folder, by the arrival it
  // came with: the message, and which of the files of that name in it. A file keeps its name when an
  // earlier file of that name goes. Absent from a thread written before the names were kept.
  readonly names?: Readonly<Record<string, string>>;
  // The name each linked document was written under in the thread's folder, by the item it is at the
  // source. Absent from a thread written before these were kept.
  readonly links?: Readonly<Record<string, string>>;
  // The version each linked document whose files the thread holds was pulled at, by the item: a write
  // that finds the same version at the source keeps those files. Absent from a thread written before
  // these were kept, whose documents are all pulled again once.
  readonly linkedVersions?: Readonly<Record<string, string>>;
  // The files the source refused for good, once the thread ran out of tries for them. A later write asks for
  // each one time with the rest, and starts no new tries. Absent when there is none.
  readonly spent?: ReadonlyArray<string>;
  // What the index pages list a thread by: its subject, when it began, and who wrote last. Absent from
  // a thread written before they were kept, until a new message writes it again.
  readonly subject?: string;
  readonly firstMessage?: string;
  readonly lastFrom?: string;
  // What each message was when the thread was written, oldest first: the marks a sweep compares, and
  // what the message index lists it by. Absent from a thread written before they were kept.
  readonly messages?: ReadonlyArray<MessageRecord>;
  // The form the note was written in, `THREAD_FORM` for a note this ask-marcel-office-sync wrote. Absent from a note an
  // older ask-marcel-office-sync wrote, which a run writes again one time.
  readonly form?: number;
  // A repair of what an older version left writes this again, and did not yet. It counts only while an entry or the queue asks for it, and
  // the record of a written note has none.
  // `files` says that the note is written, and that only the files of it are left.
  readonly again?: Mark;
};

// The form of the notes this ask-marcel-office-sync writes. A step up writes each thread again one time, whatever its
// messages: form 1 keeps the quoted part of each message.
export const THREAD_FORM = 1;

export const olderForm = (record: ThreadRecord): boolean => (record.form ?? 0) < THREAD_FORM;

// The files one linked SharePoint document produced, the way an attachment records its own: a
// conversion yields more than the markdown alone (a deck also renders a PDF, an image is kept
// beside the text read out of it), and a record naming one of them could not say what the rest are.
export type LinkedRecord = { readonly paths: ReadonlyArray<string> };

// One entry per attachment content, keyed by its content address (see `content-hash.ts`): the name it
// was stored under and the files it produced. A file a message carried is stored in its thread's own
// `_attachments` folder, so a file sent in many threads is written in each, and the entry is the one
// the last of them wrote; a picture shown in a body is stored once, in the mailbox's `_inline`. `name`
// is kept so a later run placing a different file of the same name disambiguates it rather than
// overwriting this one.
// `primary` is the file to link a reader to out of everything the conversion wrote, so a second
// message carrying the same attachment points at the same one without converting it again.
// `media` is the subset of `paths` holding pictures taken out of the document itself. They are files
// this run wrote, so the record names them, but they are not what the message carried.
// A record written by an older version can hold `text`, the words OCR read in a picture. It is not read.
export type AttachmentRecord = {
  readonly name: string;
  readonly paths: ReadonlyArray<string>;
  readonly primary: string;
  readonly media: ReadonlyArray<string>;
  // What the source refused of a file that landed: the next write of its thread converts it again.
  // Additive, so `STATE_VERSION` stays where it is.
  readonly lost?: string;
};

// Bumped whenever the shape below, or the layout it describes, changes. A file written by another
// version is refused rather than half understood: the threads of the version before this one were
// keyed by Graph's conversation id and named paths under a tree that no longer exists, so reading
// one would answer `needsRender` with false for every conversation already held and report a run
// that wrote nothing as a success. Refusing costs one full sweep, which is the honest price.
export const STATE_VERSION = 2;

// Which thread a Graph conversation belongs to, and the root message that decided it. Written once
// and never revisited: re-resolving every run would let a message arriving late, older than
// anything held, answer with a different root and rename a folder that is already on disk and
// already linked to. The cost of freezing is a merge found late rather than never, which is the
// cheaper mistake: a missed merge is a second folder, a changed one is a moved tree.
export type ConversationRecord = { readonly threadId: string; readonly root: string };

// One thread the run could not write, and how many runs have tried. Only the id is kept: everything
// a render needs is rebuilt from the conversations, which are recorded whether the render worked or
// not. Without this record a failure disappears, because the folder cursors moved on when the thread
// was swept and a delta only ever reports what changed since.
// `asked` is the day of the last try of a thread out of tries that can still arrive. `newest` is the time
// of the newest post that this try of a group thread was for: a newer one is worth a try on the same day.
export type RetryRecord = { readonly attempts: number; readonly reason: string; readonly asked?: string; readonly newest?: string };

export type MailboxState = {
  readonly version: typeof STATE_VERSION;
  readonly source: { readonly kind: 'mailbox'; readonly id: string; readonly name: string };
  readonly lastRun: string;
  // `filtered` is how many messages a cursor taken under a day has returned so far, absent for a
  // cursor that reaches everything. Graph answers a filtered delta with 5,000 messages at most, so
  // the count says when the folder must be read whole. Additive: a file from before holds none.
  readonly folders: Readonly<Record<string, { readonly name: string; readonly deltaLink?: string; readonly filtered?: number }>>;
  readonly threads: Readonly<Record<string, ThreadRecord>>;
  readonly conversations: Readonly<Record<string, ConversationRecord>>;
  readonly linked: Readonly<Record<string, LinkedRecord>>;
  readonly attachments: Readonly<Record<string, AttachmentRecord>>;
  readonly pending: ReadonlyArray<string>;
  // Additive, so `STATE_VERSION` stays where it is: a file written before this loads with an empty
  // ledger, which is what it means, and bumping would cost a full mailbox re-sweep for nothing.
  readonly retry: Readonly<Record<string, RetryRecord>>;
  // The day the folder cursors were taken reaching back to, absent when they reached everything. A
  // run reaching further back than this sweeps every folder from the start. Additive for the same
  // reason as the ledger: a file written before this reached everything.
  readonly since?: string;
  // The subject each thread still queued, or owed another try, goes by, so a run that resumes the
  // queue or tries a thread again names it on the counter as the sweep that queued it did. Kept for
  // those threads only and dropped once one is written. Additive: a file from before holds none.
  readonly titles: Readonly<Record<string, string>>;
  // The folders the sweep passes over (the outbox), by name only: a
  // conversation holds messages in them too, and each message says which folder it sits in. Kept so
  // a run that resumes its queue, and lists no folders, can still name them. Additive.
  readonly unsweptFolders: Readonly<Record<string, string>>;
  // The addresses the mailbox sends from, as the last sweep read them: what tells the message index a
  // message sent from one received. Additive: a file from before holds none.
  readonly ownAddresses: ReadonlyArray<string>;
  // The ids of the trash and the junk folder, which a prune compares with the folder of a draft.
  // Additive: a file from before holds none, and the next sweep asks for them.
  readonly wellKnown?: WellKnownFolders;
  // The folders that are the trash or the junk, or sit inside one, as the last sweep found them: what the
  // message index gives. Additive: a file from before holds none, and the next sweep finds them.
  readonly folderRoles?: FolderRoles;
  // The conversations whose thread is not known yet. Additive: a file from before holds none.
  readonly unresolved?: UnresolvedMail;
  // The folders the next run asks for first. Additive: a file from before holds none.
  readonly askFirst?: AskFirst;
} & PruneMark &
  PicturesMark &
  CarriedMark &
  LostMailMark;

export type MailStateError = { readonly kind: 'malformed'; readonly message: string };

export const MAILBOX_ID = 'me';
export const MAILBOX_NAME = 'Mailbox';

export const emptyMailboxState = (): MailboxState => ({
  version: STATE_VERSION,
  source: { kind: 'mailbox', id: MAILBOX_ID, name: MAILBOX_NAME },
  lastRun: '',
  folders: {},
  threads: {},
  conversations: {},
  linked: {},
  attachments: {},
  pending: [],
  retry: {},
  titles: {},
  unsweptFolders: {},
  ownAddresses: [],
});

export const serializeMailboxState = (state: MailboxState): string => `${JSON.stringify(state, undefined, 2)}\n`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const readString = (record: Record<string, unknown>, key: string): string | undefined => {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
};

export const stringList = (raw: unknown): ReadonlyArray<string> => (Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : []);

// A run on Windows once wrote some of these paths with backslashes. No name this tool writes can
// hold one, since every segment is sanitized, so each is read back with forward slashes and a later
// run compares the paths it builds against the same spelling.
const posixPath = (path: string): string => path.replaceAll('\\', '/');

const pathList = (raw: unknown): ReadonlyArray<string> => stringList(raw).map(posixPath);

export const threadOf = (raw: Record<string, unknown>): ThreadRecord => ({
  folder: readString(raw, 'folder') ?? '',
  conversationIds: stringList(raw['conversationIds']),
  file: posixPath(readString(raw, 'file') ?? ''),
  messageIds: stringList(raw['messageIds']),
  lastMessage: readString(raw, 'lastMessage') ?? '',
  attachments: pathList(raw['attachments']),
  inlineImages: pathList(raw['inlineImages']),
  files: Array.isArray(raw['files']) ? pathList(raw['files']) : undefined,
  names: isRecord(raw['names']) ? textsOf(raw['names']) : undefined,
  links: isRecord(raw['links']) ? textsOf(raw['links']) : undefined,
  linkedVersions: isRecord(raw['linkedVersions']) ? textsOf(raw['linkedVersions']) : undefined,
  ...(Array.isArray(raw['spent']) ? { spent: stringList(raw['spent']) } : {}),
  subject: readString(raw, 'subject'),
  firstMessage: readString(raw, 'firstMessage'),
  lastFrom: readString(raw, 'lastFrom'),
  messages: parseMessageRecords(raw['messages']),
  form: typeof raw['form'] === 'number' ? raw['form'] : undefined,
});

export const linkedOf = (entry: Record<string, unknown>): LinkedRecord => ({ paths: pathList(entry['paths']) });

// A state written before the store remembered which file to link falls back to the first one it
// wrote, which is the only one for a document and the file itself for everything else.
export const attachmentOf = (entry: Record<string, unknown>): AttachmentRecord => {
  const paths = pathList(entry['paths']);
  const lost = readString(entry, 'lost');
  return {
    name: readString(entry, 'name') ?? '',
    paths,
    primary: posixPath(readString(entry, 'primary') ?? paths[0] ?? ''),
    media: pathList(entry['media']),
    ...(lost === undefined ? {} : { lost }),
  };
};

export const retryOf = (entry: Record<string, unknown>): RetryRecord => ({
  attempts: typeof entry['attempts'] === 'number' ? entry['attempts'] : 0,
  reason: readString(entry, 'reason') ?? '',
  ...(typeof entry['asked'] === 'string' ? { asked: entry['asked'] } : {}),
  ...(typeof entry['newest'] === 'string' ? { newest: entry['newest'] } : {}),
});

export const outOfTries = (record: RetryRecord | undefined): boolean => record !== undefined && record.attempts >= MAX_CONVERSION_ATTEMPTS;

// A thread that failed once more. When its tries are over it is asked for once a day, and the day is
// kept for that. One given up by version 0.3.0 kept no day, and gets one when it is read (`given-up-again.ts`).
export const failedThread = (known: RetryRecord | undefined, reason: string, today: string): RetryRecord => {
  const attempts = (known?.attempts ?? 0) + 1;
  const earlier = outOfTries(known) && known?.asked === undefined;
  return { attempts, reason, ...askedOn(attempts, earlier ? undefined : today) };
};

type FailedFile = { readonly path: string; readonly reason: string };

const isSpent = (spent: ReadonlyArray<string>, file: FailedFile): boolean => spent.includes(file.path) && !canPass(file.reason);

// The files refused for good that the thread asks for no more: those of before that are refused still, and
// every one once the tries are over.
export const spentFiles = (before: ReadonlyArray<string> = [], failed: ReadonlyArray<FailedFile>, owed: RetryRecord | undefined): { readonly spent?: ReadonlyArray<string> } => {
  const over = owed === undefined || outOfTries(owed);
  const spent = failed.filter((file) => (over ? !canPass(file.reason) : isSpent(before, file))).map((file) => file.path);
  return spent.length === 0 ? {} : { spent };
};

// What a thread that landed without a file of its own still owes. When the tries are over, it owes only a
// file that can still arrive, asked for once a day; for any other the card in its folder says why.
export const owedFile = (known: RetryRecord | undefined, all: ReadonlyArray<FailedFile>, today: string, spent: ReadonlyArray<string> = []): RetryRecord | undefined => {
  const failed = all.filter((file) => !isSpent(spent, file));
  const first = failed[0];
  if (first === undefined) return undefined;
  const record = failedThread(known, `${first.path}: ${first.reason}`, today);
  if (!outOfTries(record)) return record;
  const passing = failed.find((file) => canPass(file.reason));
  return passing === undefined ? undefined : { ...record, reason: `${passing.path}: ${passing.reason}` };
};

// Still worth a try in the run of this day.
export const isOwed = (record: RetryRecord, today: string | undefined): boolean => !outOfTries(record) || (today !== undefined && dueAgain(record, today));

const folderOf = (entry: Record<string, unknown>): MailboxState['folders'][string] => ({
  name: readString(entry, 'name') ?? '',
  deltaLink: readString(entry, 'deltaLink'),
  ...(typeof entry['filtered'] === 'number' ? { filtered: entry['filtered'] } : {}),
});

export const mapOf = <T>(raw: unknown, parse: (entry: Record<string, unknown>) => T): Readonly<Record<string, T>> => {
  if (!isRecord(raw)) return {};
  return Object.fromEntries(Object.entries(raw).flatMap(([key, entry]) => (isRecord(entry) ? [[key, parse(entry)] as const] : [])));
};

// The same for a thread. One of an older form is written again by a repair too.
export const threadMarkLeft = (before: ThreadRecord | undefined, unlisted: boolean | undefined): Again =>
  markLeft(before !== undefined && olderForm(before) ? { again: true } : before, unlisted);

// The threads of a mailbox or of a group. One that nothing asks for any more loses its mark.
export const threadsOf = (raw: Record<string, unknown>): Readonly<Record<string, ThreadRecord>> => {
  const asked = new Set([...stringList(raw['pending']), ...Object.keys(mapOf(raw['retry'], retryOf))]);
  const marks = mapOf(raw['threads'], againOf);
  return Object.fromEntries(Object.entries(mapOf(raw['threads'], threadOf)).map(([id, thread]) => [id, asked.has(id) ? { ...thread, ...marks[id] } : thread]));
};

export const parseMailboxState = (raw: unknown): Result<MailboxState, MailStateError> => {
  if (!isRecord(raw)) return err({ kind: 'malformed', message: 'state is not an object' });
  if (!isRecord(raw['source']) || readString(raw['source'], 'kind') !== 'mailbox') return err({ kind: 'malformed', message: 'state is not a mailbox' });
  if (raw['version'] !== STATE_VERSION) return err({ kind: 'malformed', message: `state is version ${String(raw['version'])}, not ${STATE_VERSION}` });
  return ok({
    version: STATE_VERSION,
    source: { kind: 'mailbox', id: readString(raw['source'], 'id') ?? MAILBOX_ID, name: readString(raw['source'], 'name') ?? MAILBOX_NAME },
    lastRun: readString(raw, 'lastRun') ?? '',
    folders: mapOf(raw['folders'], folderOf),
    threads: threadsOf(raw),
    conversations: mapOf(raw['conversations'], (entry) => ({ threadId: readString(entry, 'threadId') ?? '', root: readString(entry, 'root') ?? '' })),
    linked: mapOf(raw['linked'], linkedOf),
    attachments: mapOf(raw['attachments'], attachmentOf),
    pending: stringList(raw['pending']),
    retry: mapOf(raw['retry'], retryOf),
    since: readString(raw, 'since'),
    titles: textsOf(raw['titles']),
    unsweptFolders: textsOf(raw['unsweptFolders']),
    ownAddresses: stringList(raw['ownAddresses']),
    ...wellKnownOf(raw['wellKnown']),
    ...parseFolderRoles(raw['folderRoles']),
    ...parseUnresolved(raw['unresolved']),
    ...parseAskFirst(raw['askFirst']),
    ...parseLostMail(raw),
    ...pruneMarkOf(raw),
    ...picturesMarkOf(raw),
    ...carriedMarkOf(raw),
  });
};

// Only the entries that are text: a subject is only ever shown, so anything else is no subject.
const textsOf = (raw: unknown): Readonly<Record<string, string>> =>
  isRecord(raw) ? Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};

// The subjects kept for the threads still queued or owed another try, and no others.
export const keptTitles = (state: MailboxState): MailboxState => ({
  ...state,
  titles: Object.fromEntries(Object.entries(state.titles).filter(([threadId]) => state.pending.includes(threadId) || state.retry[threadId] !== undefined)),
});

export const withTitles = (state: MailboxState, titles: Readonly<Record<string, string>>): MailboxState => keptTitles({ ...state, titles: { ...state.titles, ...titles } });

export const withFolderCursor = (state: MailboxState, folderId: string, name: string, deltaLink: string | undefined, filtered?: number): MailboxState => ({
  ...state,
  folders: { ...state.folders, [folderId]: { name, ...(deltaLink === undefined ? {} : { deltaLink }), ...(filtered === undefined ? {} : { filtered }) } },
});

// A folder that the mailbox no longer has.
export const withoutFolder = (state: MailboxState, folderId: string): MailboxState => ({
  ...state,
  folders: Object.fromEntries(Object.entries(state.folders).filter(([id]) => id !== folderId)),
});

// The folders this sweep passed over, as the listing named them, in place of the ones before. By id,
// so a listing that gives the same folders in another order leaves the state file as it was.
export const withUnsweptFolders = (state: MailboxState, folders: ReadonlyArray<MailFolder>): MailboxState => ({
  ...state,
  unsweptFolders: Object.fromEntries(folders.map((folder) => [folder.id, folder.name] as const).toSorted(([left], [right]) => compareText(left, right))),
});

export const withOwnAddresses = (state: MailboxState, ownAddresses: ReadonlyArray<string>): MailboxState => ({ ...state, ownAddresses });

// Every folder's name by its id, swept or passed over.
export const folderNames = (state: MailboxState): Readonly<Record<string, string>> => ({
  ...state.unsweptFolders,
  ...Object.fromEntries(Object.entries(state.folders).map(([id, folder]) => [id, folder.name])),
});

// The folders that were named before and are named otherwise now. A folder new to the listing, or
// gone from it, holds no message a thread already wrote under another name.
export const renamedFolders = (before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): ReadonlyArray<string> =>
  Object.entries(after)
    .filter(([id, name]) => before[id] !== undefined && before[id] !== name)
    .map(([id]) => id);

// The threads holding a message in one of these folders, by key, so a queue built from them comes out
// the same whatever order the state was read in.
export const threadsInFolders = (state: MailboxState, folderIds: ReadonlyArray<string>): ReadonlyArray<string> => {
  const wanted = new Set(folderIds);
  return Object.entries(state.threads)
    .filter(([, record]) => (record.messages ?? []).some((message) => wanted.has(message.folderId)))
    .map(([threadId]) => threadId)
    .sort(compareText);
};

// Every file the thread's folder held at its last write besides the note: the list that write kept,
// or, for a thread written before the list was kept, its attachments. Only what is inside the thread's
// own folder: a picture shown in a body sits in the store the whole mailbox shares, and an older write
// could list one among the attachments. A thread filed nowhere holds none, since no path is in a
// folder with no name.
export const filesOf = (record: ThreadRecord): ReadonlyArray<string> => (record.files ?? record.attachments).filter((path) => path.includes(`/threads/${record.folder}/`));

// What the write before held and this one did not write again: what the thread no longer holds.
export const filesLeft = (before: ThreadRecord | undefined, after: ThreadRecord): ReadonlyArray<string> => {
  if (before === undefined) return [];
  const kept = new Set(filesOf(after));
  return filesOf(before).filter((path) => !kept.has(path));
};

// A record that keeps listing files the write before held and this one did not write again: they stay
// on disk, and a later write that reads everything tells what the thread no longer holds.
export const stillHolding = (record: ThreadRecord, kept: ReadonlyArray<string>): ThreadRecord => ({
  ...record,
  files: [...new Set([...(record.files ?? []), ...kept])].toSorted(compareText),
});

// The names a thread's folder still holds in one of its subfolders, as its record lists them: each
// file, and the name a card stands for, since a card is the name of its file plus `.md`.
export const namesHeldIn = (folder: string, paths: ReadonlyArray<string> | undefined): ReadonlyArray<string> =>
  (paths ?? [])
    .filter((path) => path.startsWith(`${folder}/`))
    .flatMap((path) => {
      const name = path.slice(folder.length + 1);
      return name.endsWith(CARD_SUFFIX) ? [name, name.slice(0, -CARD_SUFFIX.length)] : [name];
    });

const CARD_SUFFIX = '.md';

// Whether a file is one of the files under a name in a thread's folder: the file itself, what sits
// beside it under its name (its card, its pictures, a deck's PDF), anything in a folder of that name,
// and what an archive or a saved mail of that name unpacked into: a folder named for it without its
// extension, cleaned the way the converters clean every name.
export const underName = (path: string, name: string): boolean => {
  const slash = name.lastIndexOf('/');
  const base = name.slice(slash + 1);
  const cut = base.lastIndexOf('.');
  const unpacked = `${name.slice(0, slash + 1)}${safeSegment(cut > 0 ? base.slice(0, cut) : base)}/`;
  return path === name || path.startsWith(`${name}.`) || path.startsWith(`${name}/`) || path.startsWith(unpacked);
};

// A map written in the order of its keys, so the state reads the same whatever order it was filled in.
export const inKeyOrder = (map: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(map).toSorted(([left], [right]) => compareText(left, right)));

// The two stores of a mailbox or a group inbox: the attachments by content, the linked documents by
// item.
export type FileStores = { readonly attachments: Readonly<Record<string, AttachmentRecord>>; readonly linked: Readonly<Record<string, LinkedRecord>> };

// The stores without the records of files put aside: an attachment whose file to link went, and a
// linked document one of whose files went. Left behind, a record would hand a later write a file that
// is no longer there.
export const storesWithout = (stores: FileStores, paths: ReadonlyArray<string>): FileStores => {
  const gone = new Set(paths);
  return {
    attachments: Object.fromEntries(Object.entries(stores.attachments).filter(([, record]) => !gone.has(record.primary))),
    linked: Object.fromEntries(Object.entries(stores.linked).filter(([, record]) => !record.paths.some((path) => gone.has(path)))),
  };
};

// The note of a thread, and every file beside it. `root` is the folder of the source.
export const filesOfThread = (root: string, { file, files, attachments, again }: ThreadRecord): ReadonlyArray<string> =>
  leftOf(again, `${root}/${file}`, [...(files ?? []), ...attachments]);

// The threads whose notes an older ask-marcel-office-sync wrote, each written again by the next run.
export const threadsOfOlderForm = (state: MailboxState): ReadonlyArray<string> =>
  Object.entries(state.threads)
    .filter(([, record]) => olderForm(record))
    .map(([threadId]) => threadId)
    .sort(compareText);

// The threads holding one of these messages, by key. A delta names a message removed from a folder by
// its id alone, with no conversation, so its thread is found by the ids each thread was written with.
export const threadsHolding = (state: MailboxState, messageIds: ReadonlyArray<string>): ReadonlyArray<string> => {
  const wanted = new Set(messageIds);
  return Object.entries(state.threads)
    .filter(([, record]) => record.messageIds.some((id) => wanted.has(id)))
    .map(([threadId]) => threadId)
    .sort(compareText);
};

// Every folder read again from the start, each keeping its name.
export const withoutCursors = (state: MailboxState): MailboxState => ({
  ...state,
  folders: Object.fromEntries(Object.entries(state.folders).map(([id, folder]) => [id, { name: folder.name }])),
});

// A thread is recorded when its note is written, so its record carries the form this ask-marcel-office-sync writes.
export const withThread = (state: MailboxState, conversationId: string, record: ThreadRecord): MailboxState => ({
  ...state,
  threads: { ...state.threads, [conversationId]: { ...record, form: THREAD_FORM } },
});

export const withConversation = (state: MailboxState, conversationId: string, record: ConversationRecord): MailboxState => ({
  ...state,
  conversations: { ...state.conversations, [conversationId]: record },
});

export const threadOfConversation = (state: MailboxState, conversationId: string): ConversationRecord | undefined => state.conversations[conversationId];

export const withLinked = (state: MailboxState, key: string, record: LinkedRecord): MailboxState => ({ ...state, linked: { ...state.linked, [key]: record } });

// A file sent in two threads is stored in each, and the index names one copy: the one whose path
// sorts first, which is the thread that began first. Named by the thread written last, the index
// changed with the order the threads happened to render in. A copy at the same path is the same
// thread written again, and its record is the newer one.
export const withAttachment = (state: MailboxState, hash: string, record: AttachmentRecord): MailboxState => {
  const held = state.attachments[hash];
  const kept = held !== undefined && compareText(held.primary, record.primary) < 0 ? held : record;
  return { ...state, attachments: { ...state.attachments, [hash]: kept } };
};

export const withPending = (state: MailboxState, pending: ReadonlyArray<string>): MailboxState => ({ ...state, pending });

export const withRetry = (state: MailboxState, threadId: string, record: RetryRecord): MailboxState => ({ ...state, retry: { ...state.retry, [threadId]: record } });

export const withoutRetry = (state: MailboxState, threadId: string): MailboxState => ({
  ...state,
  retry: Object.fromEntries(Object.entries(state.retry).filter(([id]) => id !== threadId)),
});

// The state without a thread whose messages are all gone: its record, the conversations that fed it,
// and its retry entry. A conversation that brings a message again later is resolved again.
export const withoutThread = (state: MailboxState, threadId: string): MailboxState => ({
  ...withoutRetry(state, threadId),
  threads: Object.fromEntries(Object.entries(state.threads).filter(([id]) => id !== threadId)),
  conversations: Object.fromEntries(Object.entries(state.conversations).filter(([, record]) => record.threadId !== threadId)),
});

// What the queue owes on top of what the sweep found. A thread the sweep queued for itself is being
// written from the messages the mailbox holds now, so the older attempt it remembers has nothing left
// to answer for: it is dropped rather than counted, which is also what lets a thread that gains a
// reply start its count over.
export const retriedThreads = (retry: Readonly<Record<string, RetryRecord>>, queued: ReadonlyArray<string>, today?: string): ReadonlyArray<string> => {
  const fresh = new Set(queued);
  const owed = Object.entries(retry).filter(([id, record]) => !fresh.has(id) && isOwed(record, today));
  return lastTriesLast(owed, ([, record]) => record.asked).map(([id]) => id);
};

// Read off the ledger rather than off this run's work, because a thread out of tries is precisely one
// this run did nothing about. Naming it every run is the point: it is the only thing standing between
// a conversation nobody can write and a conversation nobody knows about.
export const abandonedThreads = (retry: Readonly<Record<string, RetryRecord>>): ReadonlyArray<{ readonly threadId: string; readonly reason: string }> =>
  Object.entries(retry)
    .filter(([, record]) => outOfTries(record))
    .map(([threadId, record]) => ({ threadId, reason: record.reason }));

// The threads out of tries, without those that this run names by the file they wait for.
export const threadsLeft = (
  retry: Readonly<Record<string, RetryRecord>>,
  files: ReadonlyArray<{ readonly path: string; readonly reason: string }>
): ReturnType<typeof abandonedThreads> => {
  const named = new Set(files.map((file) => `${file.path}: ${file.reason}`));
  return abandonedThreads(retry).filter((entry) => !named.has(entry.reason));
};

// The threads this run gave up on, or asked for in vain once more. The count tells it, not the day: a thread
// with a new post can be refused two times on one day.
export const abandonedNow = (
  before: Readonly<Record<string, RetryRecord>>,
  after: Readonly<Record<string, RetryRecord>>,
  files: ReadonlyArray<{ readonly path: string; readonly reason: string }>
): ReturnType<typeof abandonedThreads> =>
  threadsLeft(after, files).filter(({ threadId }) => !outOfTries(before[threadId]) || before[threadId]?.attempts !== after[threadId]?.attempts);

// Every conversation resolved into one thread. Derived rather than stored beside the thread, so
// there is one place a conversation's thread is written and no second copy to fall out of step.
export const conversationsInThread = (state: MailboxState, threadId: string): ReadonlyArray<{ readonly id: string; readonly root: string }> =>
  Object.entries(state.conversations)
    .filter(([, record]) => record.threadId === threadId)
    .map(([id, record]) => ({ id, root: record.root }))
    .sort((left, right) => compareText(left.id, right.id));

// A conversation needs writing again when it holds a message the last run never saw. A message
// merely being reread changes nothing that lands on disk; a read state that flips does, and
// `marksChanged` tells it.
//
// A conversation nobody has resolved yet always needs writing, and for a second reason as well as
// the first: without a thread there is no document to have written it into.
export const needsRender = (state: MailboxState, conversationId: string, messageIds: ReadonlyArray<string>): boolean => {
  const belongs = state.conversations[conversationId];
  if (belongs === undefined) return true;
  const known = state.threads[belongs.threadId];
  if (known === undefined) return true;
  const seen = new Set(known.messageIds);
  return messageIds.some((id) => !seen.has(id));
};

// A message the sweep returned, by its id and how it is marked now: its marks, its read state, and
// when Graph last changed it.
export type SweptMarks = MessageMarks & { readonly id: string; readonly isRead?: boolean; readonly modified?: string };

// A conversation holding a message marked otherwise than when its thread was written: flagged, given
// a category or an importance, moved, read or unread, or a draft edited, which changes what the note
// says about it. A thread written before its messages were recorded has no marks to compare, and only
// a new message writes it again, as `needsRender` decides. A message recorded before its read state and
// its change time were kept is compared on its marks only.
export const marksChanged = (state: MailboxState, conversationId: string, swept: ReadonlyArray<SweptMarks>): boolean => {
  const belongs = state.conversations[conversationId];
  const known = belongs === undefined ? undefined : state.threads[belongs.threadId];
  const held = new Map((known?.messages ?? []).map((record) => [record.id, record]));
  return swept.some((message) => {
    const record = held.get(message.id);
    return record !== undefined && (!sameMarks(record, message) || readChanged(record, message) || draftChanged(record, message));
  });
};

export const countThreads = (state: MailboxState): number => Object.keys(state.threads).length;
