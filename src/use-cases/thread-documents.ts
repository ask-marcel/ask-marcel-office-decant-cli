import { join as pathUnder, relative as pathBetween } from 'node:path/posix';
import { unwrapSafelinks } from '../domain/safelink.ts';
import { saidText, saidWhyUnread, saysNoTextLayer, showsPages } from '../domain/kb-document.ts';
import type { CarriedFile } from '../domain/mail-body.ts';
import { rewriteMessageBody } from '../domain/mail-body.ts';
import { isCard, renderThreadCard, textOfStored } from '../domain/thread-card.ts';
import type { ReportEntry } from '../domain/report.ts';
import type { ThreadPart } from '../domain/thread.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { DriveReader } from './ports/drive-reader.ts';
import type { Files, FilesError } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { MessageFile } from './thread-files.ts';

// What turning placed files into documents costs: reading back what the converter wrote, and
// writing the cards. It never fetches, and never asks Graph anything. The one file it reads again, from
// the disk, is a PDF whose card says that it has no text (`trueOfPdf`).
export type DocumentDeps = {
  readonly files: Pick<Files, 'readText' | 'writeText' | 'carry'>;
  readonly drive: Pick<DriveReader, 'localMarkdown'>;
  readonly logger: Logger;
  // The zone the knowledge base counts its days in, which a card tells its day in.
  readonly timezone: string;
};

// Who the cards are written for, and where. `threadId` is what a card says it belongs to; `here` is
// the thread's own folder, which every path a card holds is relative to.
export type CardsFor = {
  readonly threadId: string;
  readonly here: string;
  readonly folder: string;
  // The files that the thread held when it was last written.
  readonly held?: ReadonlyArray<string>;
};

// The cards that a thread has now, a card of before that the disk did not let go among them. Each card that the disk refused
// is in `failed`, so the thread is written again.
export type CardsWritten = { readonly paths: ReadonlyArray<string>; readonly failed: ReadonlyArray<ReportEntry> };

// What one linked document came to: the files it produced, or the one line saying why it produced
// none. Same shape as `Placed` for an attachment, so both feed the report the same way.

// Decided where the file was placed, not worked out again from its outputs: a picture shown in a
// body is converted differently from everything else, and the placement is what knows that.
const pictureOf = (here: string, file: MessageFile): string | undefined => (file.picture === undefined ? undefined : pathBetween(here, file.picture));

// Paths are written the way a reader follows them: from the folder the conversation sits in.
// Named in one pure pass before anything is rewritten, so the link a body carries and the file on
// disk are decided together and cannot disagree. A picture shown in the body still takes a name it
// will not use, which keeps the numbering of everything after it stable whether or not it is shown.
// The card sits beside the file it stands for and takes its name, so neither the body's link nor the
// write below has to look anything up: both ask the file what it was called.
const cardNameOf = (file: MessageFile): string => `${file.asName}.md`;

// `cards` is the card folder's own path, not the segment: `pathBetween` resolves its second argument
// against the working directory, so handing it `_attachments` climbs out of the vault entirely.
// The card and the file it stands for, kept together rather than lined up by index: what a body
// links to and what the record counts as shown are two views of one file, and pairing them is what
// stops a guard standing in for an invariant that already holds.
type Carried = { readonly carried: CarriedFile; readonly stored?: string };

const carriedBy = (here: string, cards: string, files: ReadonlyArray<MessageFile>): ReadonlyArray<Carried> =>
  files.map((file) => ({
    stored: file.primary,
    carried: {
      name: file.attachment.name,
      size: file.attachment.size,
      contentType: file.attachment.contentType,
      contentId: file.attachment.contentId,
      isInline: file.attachment.isInline,
      // Only a file that reaches the attachment list uses this, and a picture never does: it is
      // shown in the body, whether or not a placeholder claimed it, so it is never listed.
      path: pathBetween(here, `${cards}/${cardNameOf(file)}`),
      picture: pictureOf(here, file),
      note: file.note,
    },
  }));

export type ThreadBodies = { readonly parts: ReadonlyArray<ThreadPart>; readonly pictures: ReadonlyArray<string> };

// A picture shown in a body is named nowhere else, so it leaves the attachment list and goes under
// `inline_images` instead. Reported as a STORE path, not as the relative one a body links by: this
// is what filters the record's attachment list, and that list names what is on disk.
//
// One path, not two. It used to report the text read out of the picture as well, back when that was
// a document beside it; the words are in the thread now, so the picture is the whole of what a
// shown file produced.
const shownPaths = (here: string, carried: ReadonlyArray<Carried>): ReadonlyArray<string> =>
  carried.flatMap((pair) => {
    // Every picture is shown now, where one shown had to be told from one merely carried, so having
    // a picture at all is the whole of the question.
    const picture = pair.carried.picture;
    return picture === undefined ? [] : [pathUnder(here, picture)];
  });

export const rewriteBodies = (here: string, cards: string, parts: ReadonlyArray<ThreadPart>, byMessage: Readonly<Record<string, ReadonlyArray<MessageFile>>>): ThreadBodies => {
  const pictures: string[] = [];
  const rewritten = parts.map((part) => {
    const carried = carriedBy(here, cards, byMessage[part.message.id] ?? []);
    const body = rewriteMessageBody(
      part.body,
      carried.map((pair) => pair.carried)
    );
    for (const path of shownPaths(here, carried)) if (!pictures.includes(path)) pictures.push(path);
    return { message: part.message, body: body.body };
  });
  return { parts: rewritten, pictures };
};

// Before 0.4.0 the card of a PDF said that it had no text layer also when a password closed it, or when
// the source refused its text one time. The PDF kept beside a card of an earlier write is read where it
// lies, and its text, or the true sentence, takes the place of the wrong one.
const trueOfPdf = async (deps: DocumentDeps, stored: string, raw: string | undefined): Promise<string> => {
  const body = unwrapSafelinks(textOfStored(stored));
  if (raw === undefined || !isCard(stored) || !(saysNoTextLayer(body) || showsPages(body))) return body;
  const read = await deps.drive.localMarkdown(raw);
  if (!read.ok) return saidWhyUnread(body, read.error);
  return read.value.trim().length > 0 ? saidText(body, unwrapSafelinks(read.value)) : body;
};

// The text that the converter wrote, from the disk, or none when no file is there. A disk that does not give it says nothing
// of the file: that is a refusal like the one of a write, so the card stays and the file is asked for again.
export const convertedText = async (files: Pick<Files, 'readText'>, path: string | undefined): Promise<Result<string | undefined, FilesError>> => {
  if (path === undefined) return ok(undefined);
  const text = await files.readText(path);
  if (text.ok) return text;
  return text.error.kind === 'not-found' ? ok(undefined) : err({ kind: 'write-failed', path, message: text.error.message });
};

const cardFailed = (deps: DocumentDeps, file: MessageFile, error: FilesError): FilesError => {
  deps.logger.warn('card.failed', { filename: file.attachment.name, cause: error.kind });
  return error;
};

// Why the card could not be written, which is logged, or nothing when it was.
const writeCard = async (deps: DocumentDeps, cards: CardsFor, part: ThreadPart, file: MessageFile, name: string): Promise<FilesError | undefined> => {
  const folder = cards.folder;
  // The output that IS the file, told by its name rather than by not being the extract. A mail
  // attached to a mail unpacks into a folder of its own parts, and a document has its pictures
  // pulled out beside it, so "the first output that is not the extract" named whichever came
  // first: a logo, in the one real case. Nothing matches when the original was not kept, and no
  // `original:` line is the truthful answer there.
  const raw = file.paths.find((path) => path.endsWith(`/${file.asName}`));
  // Read, then written back over the same path, deliberately. The converter puts the extracted
  // text at `<name>.<ext>.md` inside this folder and the card wants that exact name, because a
  // reader opening the folder should find ONE document per file, not a card and an extract
  // saying the same thing. Reading first is what makes the overwrite safe: the body comes
  // forward, and the arrival facts, who sent it and under which message, replace a stamp that
  // said which library it came from, which is the wrong question for mail. What is stored is the
  // card itself once a write before this one made it, so its own heading is left behind.
  const stored = await convertedText(deps.files, file.primary);
  if (!stored.ok) return cardFailed(deps, file, stored.error);
  const card = renderThreadCard({
    threadId: cards.threadId,
    messageId: part.message.id,
    filename: file.attachment.name,
    sender: part.message.from?.name,
    received: part.message.received,
    zone: deps.timezone,
    bytes: file.attachment.size,
    body: stored.value === undefined ? undefined : await trueOfPdf(deps, stored.value, raw),
    original: raw === undefined ? undefined : pathBetween(folder, raw),
    note: file.note,
  });
  if (file.primary !== undefined) deps.files.carry?.(`${folder}/${name}`, [file.primary]);
  const saved = await deps.files.writeText(`${folder}/${name}`, card);
  return saved.ok ? undefined : cardFailed(deps, file, saved.error);
};

// The card of a file as the thread has it after the write, or nothing when it has none. A file the write could not read
// keeps the card it had, which holds the text read out of it.
const cardAfter = async (deps: DocumentDeps, cards: CardsFor, part: ThreadPart, file: MessageFile, name: string): Promise<CardsWritten> => {
  const path = `${cards.folder}/${name}`;
  const refused = file.kept === true ? undefined : await writeCard(deps, cards, part, file, name);
  if (refused === undefined) return { paths: [path], failed: [] };
  return {
    paths: cards.held?.includes(path) === true ? [path] : [],
    failed: [{ path: file.attachment.name, reason: `${refused.kind}: ${refused.message}`, messageId: part.message.id }],
  };
};

// One card per file the thread carried, written HERE rather than inside the conversion. The
// conversion is short-circuited whenever a content is already in the store, which is the common
// case for everything after the first thread that carried it, so a card written there would exist
// only for the thread that happened to arrive first. Every other thread would then name files in
// its head that its own folder said nothing about.
export const writeCards = async (
  deps: DocumentDeps,
  cards: CardsFor,
  parts: ReadonlyArray<ThreadPart>,
  byMessage: Readonly<Record<string, ReadonlyArray<MessageFile>>>
): Promise<CardsWritten> => {
  const paths: string[] = [];
  const failed: ReportEntry[] = [];
  const carded = new Set<string>();
  for (const part of parts) {
    for (const file of byMessage[part.message.id] ?? []) {
      // A picture is shown in the message itself, so a card for it would stand for something that
      // stands for itself. Every file the thread shows is a picture, so this is the one question.
      if (file.picture !== undefined) continue;
      // One card per FILE, not per arrival: a signature riding on ten messages of one thread is one
      // file on disk and reads as one entry in the folder beside it.
      const name = cardNameOf(file);
      if (carded.has(name)) continue;
      carded.add(name);
      const done = await cardAfter(deps, cards, part, file, name);
      paths.push(...done.paths);
      failed.push(...done.failed);
    }
  }
  return { paths, failed };
};
