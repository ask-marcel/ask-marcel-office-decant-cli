import { relative as pathBetween } from 'node:path/posix';
import { withoutFrontMatter } from '../domain/front-matter.ts';
import { unwrapSafelinks } from '../domain/safelink.ts';
import { holdsLinkedText, renderLinkCard } from '../domain/link-card.ts';
import { namesHeldIn, underName } from '../domain/mail-state.ts';
import type { LinkedRecord } from '../domain/mail-state.ts';
import type { LinkAddress } from '../domain/refused-link.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import type { ReportEntry } from '../domain/report.ts';
import { GONE_REASON, NO_ACCESS_REASON, partEntries, skipReason, unreadReason, withLastRead, withPerhapsLastRead } from '../domain/report.ts';
import { contentHash } from '../domain/content-hash.ts';
import { fitSegment, safeSegment, sameIgnoringCase } from '../domain/kb-path.ts';
import { linkDestination } from '../domain/markdown-link.ts';
import { splitQuoted } from '../domain/quoted-part.ts';
import { freeName } from '../domain/thread-card.ts';
import { peekAt } from './peek-at.ts';
import type { ConvertFile, ConvertOutcome } from './convert-file.ts';
import { heldInPlace, putBack, setAside, withEarlier } from './put-aside.ts';
import type { PutAsideDeps, SetAside } from './put-aside.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import { versionOf } from '../domain/drive-item.ts';
import { lacksRefusedPart } from '../domain/retry-policy.ts';
import { causeKind } from '../domain/utilities/cause-kind.ts';
import type { DriveReader, DriveReaderError } from './ports/drive-reader.ts';
import { ATTACHMENTS_FOLDER } from './thread-files.ts';
import type { Result } from '../domain/result.ts';
import { convertedText } from './thread-documents.ts';
import type { Files, FilesError } from './ports/files.ts';
import type { LinkedFile, MailReader, UnopenedLink } from './ports/mail-reader.ts';
import type { Logger } from './ports/logger.ts';

// What following a link costs, named rather than taken whole: this asks the mailbox for the links a
// message holds, the drive for one document's own metadata, and its bytes when a message carried a
// file of that name, and the converter for its text. It never reads a message, never lists an
// attachment, and never touches the mailbox root.
export type LinkDeps = {
  readonly reader: Pick<MailReader, 'sharepointLinks'>;
  readonly drive: Pick<DriveReader, 'item' | 'bytes'>;
  readonly files: Pick<Files, 'readText' | 'writeText' | 'carry'>;
  // Where a copy goes that a version nobody can read takes the place of. Absent, nothing is put aside.
  readonly archive?: PutAsideDeps;
  readonly convertFile: ConvertFile;
  readonly logger: Logger;
  // The source this thread came from, which is what a pulled document is stamped with. One vault
  // holds a mailbox and any number of group inboxes, and a document naming the wrong one sends a
  // reader looking in a folder it never came from.
  readonly sourceName: string;
  // The zone the knowledge base counts its days in, which a card tells its day in.
  readonly timezone: string;
  // How long a path may be as ask-marcel-office-sync writes it. Absent, names are not cut for length.
  readonly pathBudget?: number;
};

// What following the links of a message reads of it: which message it is, when it came, and its text.
// A mail thread hands over its parts whole. A chat, which has no mail, hands over these three.
type LinkingMessage = Pick<MailMessage, 'id' | 'received'>;

export type LinkingPart = { readonly message: LinkingMessage; readonly body: string };

// The folder a thread keeps what it pointed at in, holding the documents and the cards standing for
// them together: one entry per thing depended on, whether or not the thing itself could be pulled.
const LINKED_FOLDER = '_linked';

type Pulled = {
  readonly record?: LinkedRecord;
  // Said on the card without being counted as something that went wrong. A share that points at a
  // folder is the ordinary case, not a document the converter could not read.
  readonly note?: string;
  // Read off the document at the source, so the card can say which version of it the thread meant.
  readonly lastModified?: string;
  readonly modifiedBy?: string;
  readonly skipped?: ReportEntry;
  readonly failed?: ReportEntry;
  // What the source refused of a document that landed, which the next write asks for again.
  readonly partly?: ReportEntry;
  // The source refused the document for itself: no access, or nothing there.
  readonly refused?: true;
  // The thread holds good text of it, which stays: it is all there is left.
  readonly keepsText?: true;
  // The files a zip the library read in part kept back, or the sheets too large for a note, which only
  // the report names: the document was read.
  readonly leftOut?: ReadonlyArray<ReportEntry>;
  // The version of the document whose files this write holds, pulled now or kept from the write before.
  readonly version?: string;
  // Kept as the write before left it: the source has the version the thread pulled then.
  readonly held?: true;
};

// What one message pointed at, kept per message so a card can say when the thread referenced it.
type MessageLink = {
  readonly link: LinkedFile;
  // Which message pointed at it, so the message index can list what each message linked to.
  readonly messageId: string;
  readonly received: string;
  // What the document was called inside this thread's folder. The card is this plus `.md`, so the
  // pair is one decision taken once, before the pull, and a document nobody could fetch still has a
  // name for its card to be written under.
  readonly asName: string;
  readonly paths: ReadonlyArray<string>;
  readonly lastModified?: string;
  readonly modifiedBy?: string;
  readonly note?: string;
  // A document the thread pulled before that this write could not pull: its card stays as it was.
  readonly kept?: boolean;
  // A document the thread holds from a write before, at the version the source has now: not pulled
  // again, and its card stays as it was.
  readonly held?: boolean;
};

export type LinkedTally = {
  readonly paths: ReadonlyArray<string>;
  readonly linked: Record<string, LinkedRecord>;
  readonly referenced: ReadonlyArray<MessageLink>;
  readonly skipped: ReadonlyArray<ReportEntry>;
  readonly failed: ReadonlyArray<ReportEntry>;
  // The name each document was written under, by the item it is at the source, so the next write
  // gives it the same one.
  readonly names: Readonly<Record<string, string>>;
  // Where in the thread's folder this write could not read what the thread held: a document it could
  // not pull, or every document when a message's links could not be listed. What sits under them is
  // kept.
  readonly unread: ReadonlyArray<string>;
  // The version of each document whose files the thread holds after this write, by the item.
  readonly versions: Readonly<Record<string, string>>;
  // The kind of the error for each message whose list was refused.
  readonly unlisted: ReadonlyArray<string>;
  // The files the source refused for themselves, which are asked for again on later days.
  readonly refused: ReadonlyArray<LinkAddress>;
};

// What the thread held when it was last written: the name each linked document was written under,
// every file of its folder, and the version of each document it pulled. Empty for a thread never
// written.
export type LinksHeld = {
  readonly links?: Readonly<Record<string, string>>;
  readonly held?: ReadonlyArray<string>;
  readonly versions?: Readonly<Record<string, string>>;
};

// A file a message of this write carried, by the name it came by: a linked document with its bytes is
// that file, and is not pulled a second time.
export type AttachedCopy = { readonly name: string; readonly hash: string; readonly card: string };

// Where this write's linked documents go, how big one may be, and what its messages carried.
export type LinksPlace = { readonly here: string; readonly maxBytes: number; readonly carried: ReadonlyArray<AttachedCopy> };

// Asked only of a message whose text carries one. `extract-sharepoint-links-in-mail` costs a Graph
// call per message and fetches the message again to scan it, and a full run over this mailbox spent
// a thousand of those to find thirty-six links. The body is already in hand, so it decides.
//
// The guard reads the CONVERTED markdown while the extractor reads the body Graph holds, so in
// principle a link surviving only in an HTML attribute the conversion dropped would now be missed.
// Measured against the vault before this landed: all thirty-six links sat in threads whose text
// carries the URL, none would have been lost. Any host, not the tenant's own: half this mailbox is
// vendors and partners sharing from their own SharePoint.
const POINTS_SOMEWHERE = /sharepoint\./i;

// Each path once, in the order first met.
const addAll = (into: string[], paths: ReadonlyArray<string>): void => {
  for (const path of paths) if (!into.includes(path)) into.push(path);
};

// A document this write already read is referenced again rather than read again, whatever came of it:
// its card is written from the first mention, and one that failed is tried again on the next run, as
// the thread is. A later mention counts nothing a second time. One the thread holds from a write
// before under the same name is offered to the read, which keeps it when the source still has the
// version the thread pulled.
const pulledOnce = async (deps: LinkDeps, following: Following, link: LinkedFile, key: string, asName: string): Promise<Pulled> => {
  if (following.pulled[key] !== undefined) return {};
  const document = following.documents[key];
  const pulled = await pullLinked(deps, following.place, link, asName, document?.name === asName ? document : undefined);
  following.pulled[key] = pulled;
  return pulled;
};

const referenceOf = (link: LinkedFile, message: LinkingMessage, asName: string, pulled: Pulled): MessageLink => ({
  link,
  messageId: message.id,
  received: message.received,
  asName,
  paths: pulled.record?.paths ?? [],
  lastModified: pulled.lastModified,
  modifiedBy: pulled.modifiedBy,
  note: (pulled.skipped ?? pulled.failed ?? pulled.partly)?.reason ?? pulled.note,
});

// The name a document was given already, in this write or the one before, if it was.
const nameFor = (key: string, names: Readonly<Record<string, string>>, recorded: Readonly<Record<string, string>>): string | undefined => names[key] ?? recorded[key];

// What following the links of one write works from, and adds to as it goes.
type Following = {
  readonly place: LinksPlace;
  readonly here: string;
  // The name each document was written under before, and every name the folder holds on disk.
  readonly recorded: Readonly<Record<string, string>>;
  readonly held: ReadonlyArray<string>;
  readonly linked: Record<string, LinkedRecord>;
  // What came of reading each document in this write, by item.
  readonly pulled: Record<string, Pulled>;
  // The documents the thread holds from a write before, by item, with the name their files go by.
  readonly documents: Readonly<Record<string, HeldDocument>>;
  // The version each document was pulled at in the write before, and in this one.
  readonly before: Readonly<Record<string, string>>;
  readonly versions: Record<string, string>;
  readonly names: Record<string, string>;
  readonly paths: string[];
  readonly skipped: ReportEntry[];
  readonly failed: ReportEntry[];
  readonly unlisted: string[];
  readonly referenced: MessageLink[];
  readonly unread: string[];
  readonly refused: LinkAddress[];
};

// The name a document is written under, cut as the converter cuts it to fit a deep disk: the card takes
// the name the document's text was written under, and reads the text back from it. A name recorded
// before names were cut is cut the same way.
const linkedName = (deps: LinkDeps, following: Following, key: string, link: LinkedFile): string => {
  const folder = `${following.here}/${LINKED_FOLDER}`;
  const named = nameFor(key, following.names, following.recorded);
  if (named !== undefined) return fitSegment(folder, safeSegment(named), deps.pathBudget);
  return freeName(folder, link.name, [...following.held, ...Object.values(following.names)], deps.pathBudget);
};

// The version of the files the thread holds for a document. A document the thread could not pull now
// keeps the card it had, and so the version that card came from. A source that gave no version gives
// nothing to keep a document by.
const keepVersion = (following: Following, key: string, version: string | undefined): void => {
  if (version !== undefined && version !== '') following.versions[key] = version;
};

// A document that failed now keeps the card it had. One that the source refused for itself keeps it when
// the thread has its text: that text is all there is left of it.
const keepsCard = (following: Following, key: string, pulled: Pulled): boolean => {
  if (following.recorded[key] === undefined) return false;
  return pulled.failed !== undefined || pulled.keepsText === true;
};

// One document a message pointed at. A document the thread pulled before that cannot be pulled now
// keeps the card it had, which holds its text, and what it had beside the card is named as unread.
const followLink = async (deps: LinkDeps, following: Following, message: LinkingMessage, link: LinkedFile): Promise<void> => {
  const key = `${link.driveId}:${link.itemId}`;
  const asName = linkedName(deps, following, key, link);
  following.names[key] = asName;
  const pulled = await pulledOnce(deps, following, link, key, asName);
  // Named with the message that linked it and its link, so that a program can ask its owner for it.
  const linkedBy = { messageId: message.id, url: link.url };
  if (pulled.skipped !== undefined) following.skipped.push({ ...pulled.skipped, ...linkedBy });
  following.skipped.push(...(pulled.leftOut ?? []));
  const missed = pulled.failed ?? pulled.partly;
  if (missed !== undefined) following.failed.push({ ...missed, ...linkedBy });
  if (pulled.refused === true) following.refused.push({ driveId: link.driveId, itemId: link.itemId });
  const kept = keepsCard(following, key, pulled);
  if (kept) addAll(following.unread, [`${following.here}/${LINKED_FOLDER}/${asName}`]);
  keepVersion(following, key, kept ? following.before[key] : pulled.version);
  // Recorded whether or not it came: a card for a document nobody could pull is the only place the
  // thread's dependence on it is written down.
  following.referenced.push({ ...referenceOf(link, message, asName, pulled), kept, held: pulled.held === true });
  if (pulled.record === undefined) return;
  following.linked[key] = pulled.record;
  addAll(following.paths, pulled.record.paths);
};

// A document is named by its item, so a message whose links went unread cannot say which were its
// own: every document the thread linked keeps its name until a write that lists them all.
const keepRecorded = (following: Following): void => {
  for (const [key, name] of Object.entries(following.recorded)) {
    if (following.names[key] !== undefined) continue;
    following.names[key] = name;
    keepVersion(following, key, following.before[key]);
  }
};

// Every document the thread linked before stays, since any of them can be the one that was not read.
const keepAllLinked = (following: Following): void => {
  addAll(following.unread, [`${following.here}/${LINKED_FOLDER}`]);
  keepRecorded(following);
};

// Why the source refused a file, when it did so for the file itself: the person has no access to it, or
// it is not there. Such a file is left in place, and asked for on two later days (`refused-links.ts`).
export const refusedForGood = (error: DriveReaderError): string | undefined => {
  if (refusedAccess(error)) return NO_ACCESS_REASON;
  return error.kind === 'permanent' && (error.status === 404 || error.status === 410) ? GONE_REASON : undefined;
};

// Why a link that the source did not open is left in place, or undefined when the next run asks again.
const neverOpens = (error: DriveReaderError): string | undefined =>
  refusedForGood(error) ?? (error.kind === 'permanent' ? `the source does not open this link: ${error.message}` : undefined);

// A link that the source did not open is named with the message that holds it: left in place when no run
// can open it, else failed, so the thread is written again on the next run. What it led to is not known,
// so nothing the thread linked before is taken for gone in the meantime.
const nameUnopened = (deps: LinkDeps, following: Following, messageId: string, link: UnopenedLink): void => {
  const entry = { path: link.name, messageId, ...(link.url === undefined ? {} : { url: link.url }) };
  const never = 'reason' in link ? link.reason : neverOpens(link.error);
  const holdsCopies = !('reason' in link) && Object.keys(following.recorded).length > 0;
  if (never !== undefined) following.skipped.push({ ...entry, reason: holdsCopies ? withPerhapsLastRead(never) : never });
  if ('reason' in link) return;
  if (never === undefined) {
    deps.logger.warn('linked.unopened', { messageId, cause: link.error.kind });
    following.failed.push({ ...entry, reason: `${link.error.kind}: ${link.error.message}` });
  } else if (link.url !== undefined && refusedForGood(link.error) !== undefined) following.refused.push({ url: link.url });
  keepAllLinked(following);
};

// Only the own text decides: the library reads the links of the whole message, and a link only in the
// quoted part was followed by the message that sent it, so asking would pull a chain's links again.
const followMessage = async (deps: LinkDeps, following: Following, part: LinkingPart): Promise<void> => {
  if (!POINTS_SOMEWHERE.test(splitQuoted(part.body).own)) return;
  const found = await deps.reader.sharepointLinks(part.message.id);
  // Named as failed, as a message whose attachments cannot be listed is: the thread is written again
  // on the next run. Any document the thread pointed at may still be linked from this message, so
  // none is taken for gone in the meantime.
  if (!found.ok) {
    following.failed.push({ path: `message ${part.message.id}`, reason: `could not list what it links to: ${found.error.message}` });
    following.unlisted.push(found.error.kind);
    keepAllLinked(following);
    return;
  }
  for (const link of found.value) {
    if ('itemId' in link) await followLink(deps, following, part.message, link);
    else nameUnopened(deps, following, part.message.id, link);
  }
};

// A document the thread holds from a write before: the name it was written under, the version it was
// pulled at, its card, and its files. `landed` is false when the state does not say that it came whole: its
// card then tells whether it holds a text.
type HeldDocument = { readonly name: string; readonly version?: string; readonly landed: boolean; readonly card: string; readonly record: LinkedRecord };

// The name a file of the linked folder belongs to: the file of that name, what sits beside it under the
// name (its card, its pictures, a deck's PDF), and what an archive or a saved mail of that name
// unpacked into a folder named for it. Another document can have a name that opens the same way, so
// the longest one wins.
const ownerOf = (folder: string, names: ReadonlyArray<string>, path: string): string | undefined =>
  names
    .filter((name) => underName(path, `${folder}/${name}`))
    .reduce<string | undefined>((longest, name) => (longest === undefined || name.length > longest.length ? name : longest), undefined);

// The documents a thread written again can keep as its last write left them: one whose card is among
// the files it holds, with the version it was pulled at. One the source has at another version, or at
// none the thread recorded, is pulled again, as is every document of a thread written before the
// versions were kept.
const heldDocuments = (folder: string, before: LinksHeld): Record<string, HeldDocument> => {
  const named = Object.entries(before.links ?? {});
  const names = named.map(([, name]) => name);
  return Object.fromEntries(
    named.flatMap(([key, name]) => {
      const paths = (before.held ?? []).filter((path) => ownerOf(folder, names, path) === name);
      return paths.includes(`${folder}/${name}.md`)
        ? [
            [
              key,
              {
                name,
                version: before.versions?.[key],
                landed: before.versions === undefined || before.versions[key] !== undefined,
                card: `${folder}/${name}.md`,
                record: { paths },
              },
            ] as const,
          ]
        : [];
    })
  );
};

export const linkedFiles = async (deps: LinkDeps, place: LinksPlace, parts: ReadonlyArray<LinkingPart>, before: LinksHeld): Promise<LinkedTally> => {
  const { here } = place;
  // Within this thread only, the way its attachments are. The same weekly report linked from thirty
  // mails across ten threads is pulled once per thread rather than once for the mailbox: a folder
  // that has to reach into another thread to be read is not self-contained, and the document is the
  // cheap half of what a thread costs.
  // One name per document, not per mention: a deck cited in four replies is one file. A document keeps
  // the name it was written under before; a new one avoids every name handed out, recorded, or held
  // on disk, so it never takes the name of a document whose message went.
  const recorded = before.links ?? {};
  const held = [...Object.values(recorded), ...namesHeldIn(`${here}/${LINKED_FOLDER}`, before.held)];
  const documents = heldDocuments(`${here}/${LINKED_FOLDER}`, before);
  const following: Following = {
    place,
    here,
    recorded,
    held,
    linked: {},
    pulled: {},
    documents,
    before: before.versions ?? {},
    versions: {},
    names: {},
    paths: [],
    skipped: [],
    failed: [],
    unlisted: [],
    referenced: [],
    unread: [],
    refused: [],
  };
  for (const part of parts) await followMessage(deps, following, part);
  // A thread written before the names were kept cannot tell what a failure was: none of its linked
  // documents is taken for gone until a write that reads everything.
  if (before.links === undefined && following.failed.length > 0) addAll(following.unread, [`${here}/${LINKED_FOLDER}`]);
  const { paths, linked, referenced, skipped, failed, names, unread, versions, unlisted, refused } = following;
  return { paths, linked, referenced, skipped, failed, names, unread, versions, unlisted, refused };
};

// A document a message of the thread also carried, when its bytes are that file's: the name says when
// to compare, since Graph's size for an attachment is not its byte count, and the bytes decide. A file
// the thread kept was within the size cap, so a document past it is never downloaded to compare.
const carriedAs = async (deps: LinkDeps, place: LinksPlace, link: LinkedFile, item: DriveItem): Promise<AttachedCopy | undefined> => {
  const named = place.carried.filter((file) => sameIgnoringCase(file.name, item.name));
  if (named.length === 0 || item.size > place.maxBytes) return undefined;
  const bytes = await deps.drive.bytes({ driveId: link.driveId, itemId: link.itemId });
  const hash = bytes.ok ? contentHash(bytes.value) : undefined;
  return named.find((file) => file.hash === hash);
};

const carriedNote = (file: AttachedCopy): string => {
  const card = linkDestination(['..', ATTACHMENTS_FOLDER, file.card].join('/'));
  return `It is the same file as one a message of this thread carried, so it is not kept twice: [${file.name}](${card}).`;
};

// The person has no access to the file at the source: Graph answers 403 (`accessDenied`). The next run
// gets the same answer most of the time, so it is not a failure.
export const refusedAccess = (error: DriveReaderError): boolean => error.kind === 'permanent' && error.status === 403;

// A document that came without its pictures has no version, and its text is good all the same. A card that
// cannot be read for the moment is taken for good.
const holdsGood = async (files: Pick<Files, 'readText'>, held: HeldDocument): Promise<boolean> => {
  if (held.landed) return true;
  const card = await peekAt(files, held.card);
  return card.ok ? holdsLinkedText(card.value) : card.error.kind !== 'not-found';
};

// A document whose metadata the drive did not give: left in place when the person has no access to
// it or it is not there, and failed, to be tried again, for every other cause.
const unreadItem = async (deps: LinkDeps, link: LinkedFile, error: DriveReaderError, held: HeldDocument | undefined): Promise<Pulled> => {
  const refused = refusedForGood(error);
  if (!refusedAccess(error)) deps.logger.warn('linked.failed', { itemId: link.itemId, name: link.name, cause: error.kind });
  if (refused !== undefined) {
    // Without a version the card tells, also in a state from before the versions: one that only gives a reason is
    // written again with the reason of today.
    const keeps = held !== undefined && (await holdsGood(deps.files, { ...held, landed: held.version !== undefined }));
    return { skipped: { path: link.name, reason: keeps ? withLastRead(refused) : refused }, refused: true, ...(keeps ? { keepsText: true as const } : {}) };
  }
  return { failed: { path: link.name, reason: `${error.kind}: ${error.message}` } };
};

// The place made for a version that nobody can read: `make` puts the files of the version before aside and
// gives the reason when they would not move, `undo` puts them back, and `said` adds where they went.
type Room = { readonly make: () => Promise<string | undefined>; readonly undo: () => Promise<void>; readonly said: (reason: string) => string; readonly made: () => boolean };

const roomFor = (deps: LinkDeps, held: HeldDocument | undefined): Room => {
  const { archive } = deps;
  let aside: SetAside = { moved: [], failed: [] };
  const undo = async (): Promise<void> => {
    if (archive === undefined) return;
    for (const missed of await putBack(archive, aside)) deps.logger.warn('restore.failed', { path: missed.path, cause: missed.error.kind });
    aside = { moved: [], failed: [] };
  };
  const make = async (): Promise<string | undefined> => {
    if (archive === undefined || held === undefined || !(await holdsGood(deps.files, held))) return undefined;
    aside = await setAside(archive, held.record.paths);
    const stuck = await heldInPlace(archive, aside);
    if (stuck !== undefined) await undo();
    return stuck;
  };
  return { make, undo, said: (reason) => (archive === undefined ? reason : withEarlier(archive.kbRoot, reason, aside)), made: () => aside.moved.length > 0 };
};

// A document that is left out now: the copy the thread holds goes aside, or stays when it would not move.
const leftOutNow = async (name: string, reason: string, room: Room): Promise<Pulled> => {
  const stuck = await room.make();
  return stuck === undefined ? { skipped: { path: name, reason: room.said(reason) } } : { failed: { path: name, reason: stuck } };
};

// What the report says of a document that landed and was not read whole: the files an archive kept back, a
// damaged PDF, or one that a password closes now, whose earlier version could be read.
const leftOutOf = (name: string, outcome: Extract<ConvertOutcome, { readonly kind: 'converted' }>, room: Room): ReadonlyArray<ReportEntry> => {
  if (outcome.unread === undefined || (outcome.unread === 'protected' && !room.made())) return partEntries(name, outcome);
  return [{ path: name, reason: room.said(unreadReason(outcome.unread)) }];
};

// A document that landed without its pictures or its pages is named as failed. Its version is not
// recorded, so the next write of the thread pulls it again.
const landedAs = (name: string, version: string, lost: string | undefined): Pick<Pulled, 'partly' | 'version'> =>
  lost !== undefined && lacksRefusedPart(lost) ? { partly: { path: name, reason: lost } } : { version };

// The same route a file found by walking a library takes. A linked document is read for its own
// metadata first, because the name in the link cannot say which version it is, how big it is, or what
// kind of thing it is: the version decides whether a thread that holds it pulls it again, the size
// whether it is pulled at all, and the kind whether a deck also renders a PDF beside its text.
const pullLinked = async (deps: LinkDeps, place: LinksPlace, link: LinkedFile, asName: string, held: HeldDocument | undefined): Promise<Pulled> => {
  const { here, maxBytes } = place;
  const { driveId, itemId, name } = link;
  const found = await deps.drive.item({ driveId, itemId });
  // The copy of an earlier version that the thread holds, put aside before a card that has no text takes
  // its place. A run that cannot move it keeps it, and tries again.
  const room = roomFor(deps, held);
  if (!found.ok) return unreadItem(deps, link, found.error, held);
  const { lastModified, modifiedBy } = found.value;
  // What somebody shares is as often a folder as a file, and a folder is not a document that failed:
  // there is nothing to pull and nothing went wrong. It was reaching the converter, which refused it
  // for having no extension, so a thread saying plainly that a folder was shared reported a file it
  // could not read. The card still stands, being the record that the thread depended on it.
  if (found.value.kind === 'folder') return { note: 'It is a folder at the source, so there was nothing to pull.', lastModified, modifiedBy };
  const twin = await carriedAs(deps, place, link, found.value);
  if (twin !== undefined) return { note: carriedNote(twin), lastModified, modifiedBy };
  // The metadata read is what a thread written again for a flag or a reply pays for a document it holds:
  // the same version at the source is not pulled or converted a second time. A file a message attached
  // came first: the attachment is the copy a thread keeps.
  const version = versionOf(found.value);
  if (held !== undefined && held.version === version) return { record: held.record, lastModified, modifiedBy, version, held: true };
  const outcome = await deps.convertFile({
    item: found.value,
    driveId,
    site: deps.sourceName,
    library: LINKED_FOLDER,
    maxBytes,
    into: `${here}/${LINKED_FOLDER}`,
    asName,
    beforeUnread: room.make,
  });
  // An archive the library read in part lands, and what it left in the archive goes to the report.
  if (outcome.kind === 'converted')
    return { record: { paths: outcome.outputs }, lastModified, modifiedBy, ...landedAs(name, version, outcome.lost), leftOut: leftOutOf(name, outcome, room) };
  deps.logger.warn(outcome.kind === 'skipped' ? 'linked.skipped' : 'linked.failed', { itemId, name, cause: causeKind(outcome.reason) });
  if (outcome.kind === 'failed') {
    await room.undo();
    return { failed: { path: name, reason: outcome.reason } };
  }
  // The reason names the file at the SOURCE, not the link. A message can point at a document under
  // any words it likes, and `.docx, which this tool does not read` about a recording is a lie the
  // link's own label would have told.
  return leftOutNow(name, skipReason(outcome.reason, maxBytes, found.value.name), room);
};

// Writes the card of a document.
const writeLinkCard = async (deps: LinkDeps, threadId: string, folder: string, entry: MessageLink): Promise<Result<void, FilesError>> => {
  // Read, then written back over the same path, the way an attachment card is: the converter puts
  // the document's text at `<name>.md` in this folder and the card wants that exact name, so a
  // reader opening the folder finds ONE document per thing the thread pointed at. Reading first
  // is what makes the overwrite safe, the text coming forward under the thread's own facts.
  const text = entry.paths.find((path) => path.endsWith('.md'));
  const stored = await convertedText(deps.files, text);
  if (!stored.ok) return stored;
  const original = entry.paths.find((path) => path.endsWith(`/${entry.asName}`));
  const card = renderLinkCard({
    threadId,
    title: entry.link.name,
    url: entry.link.url,
    inMessage: entry.received,
    zone: deps.timezone,
    lastModified: entry.lastModified,
    modifiedBy: entry.modifiedBy,
    body: stored.value === undefined ? undefined : unwrapSafelinks(withoutFrontMatter(stored.value)),
    original: original === undefined ? undefined : pathBetween(folder, original),
    note: entry.note,
  });
  if (text !== undefined) deps.files.carry?.(`${folder}/${entry.asName}.md`, [text]);
  return deps.files.writeText(`${folder}/${entry.asName}.md`, card);
};

// One card per document the thread pointed at, beside the thread rather than in the store the
// document itself sits in. Written here for the same reason the attachment cards are: a document
// another thread already pulled is referenced without being fetched again, so a card written where
// the fetching happens would exist only for the thread that got there first. Hands back the cards the
// thread has now, which it records with the rest of what its folder holds, a card of before (`held`) that the
// disk did not let go among them. A document whose card was refused failed, and has no version, so the next write pulls it
// again.
export const writeLinkCards = async (
  deps: LinkDeps,
  threadId: string,
  here: string,
  links: LinkedTally,
  held: ReadonlyArray<string> | undefined
): Promise<{ readonly cards: ReadonlyArray<string>; readonly links: LinkedTally }> => {
  const folder = `${here}/${LINKED_FOLDER}`;
  const written: string[] = [];
  const failed: ReportEntry[] = [];
  const refused = new Set<string>();
  // One card per document, not per mention. A deck cited in four replies is one thing the thread
  // depended on, and the card says when it was first pointed at.
  const seen = new Set<string>();
  for (const entry of links.referenced) {
    const key = `${entry.link.driveId}:${entry.link.itemId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const name = `${entry.asName}.md`;
    // A document the write could not pull keeps the card it had, which holds the text read out of it,
    // and so does one the thread holds from a write before.
    if (entry.kept === true || entry.held === true) {
      written.push(`${folder}/${name}`);
      continue;
    }
    const saved = await writeLinkCard(deps, threadId, folder, entry);
    const isHeld = held?.includes(`${folder}/${name}`) === true;
    if (saved.ok || isHeld) written.push(`${folder}/${name}`);
    if (saved.ok) continue;
    deps.logger.warn('card.failed', { filename: entry.link.name, cause: saved.error.kind });
    refused.add(key);
    // One that failed by itself is not named a second time for its card.
    if (!links.failed.some((one) => one.url === entry.link.url))
      failed.push({ path: entry.link.name, reason: `${saved.error.kind}: ${saved.error.message}`, messageId: entry.messageId, url: entry.link.url });
  }
  const versions = Object.fromEntries(Object.entries(links.versions).filter(([key]) => !refused.has(key)));
  return { cards: written, links: { ...links, versions, failed: [...links.failed, ...failed] } };
};
