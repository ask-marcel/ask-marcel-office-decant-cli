import { embedsImages, nameCopies, planFile } from '../domain/conversion-plan.ts';
import type { ConversionRoute } from '../domain/conversion-plan.ts';
import type { DocumentStamp } from '../domain/kb-document.ts';
import { renderCalendar } from '../domain/icalendar.ts';
import { shortcutLink } from '../domain/internet-shortcut.ts';
import type { MimePart } from '../domain/mime.ts';
import { readMime } from '../domain/mime.ts';
import { byteString } from '../domain/mime-text.ts';
import { besideTheNote, largeSheets } from '../domain/library-hints.ts';
import { linkMembers, placeMembers } from '../domain/archive-members.ts';
import { unwrapSafelinks } from '../domain/safelink.ts';
import type { CarriedPart } from '../domain/saved-mail.ts';
import { savedMailBody } from '../domain/saved-mail.ts';
import {
  NO_TEXT_NOTE,
  PDF_TEXT_REFUSED_NOTE,
  PICTURE_NOTE,
  DAMAGED_PDF_NOTE,
  PROTECTED_PDF_NOTE,
  SCANNED_PDF_NOTE,
  VECTOR_NOTE,
  isDamagedPdf,
  kbDocument,
} from '../domain/kb-document.ts';
import { fitSegment, safeSegment } from '../domain/kb-path.ts';
import { holdsWholeText } from '../domain/thread-card.ts';
import { renderZipManifest } from '../domain/zip-manifest.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { ArchiveCut, SkipReason } from '../domain/report.ts';
import type { ArchiveEntries } from './ports/drive-reader.ts';
import type { Files, FilesError } from './ports/files.ts';
import type { MailAttachment, MailReaderError, ThreadReader } from './ports/mail-reader.ts';
import type { Logger } from './ports/logger.ts';
import { placeImages } from './place-images.ts';
import { carriedText } from './carried-text.ts';
import { savedMailText } from './saved-mail-text.ts';
import type { HtmlToMarkdown } from './saved-mail-text.ts';

export type ConvertAttachmentDeps = {
  readonly reader: ThreadReader;
  readonly files: Files;
  readonly logger: Logger;
  // Unpacking reads a file already on disk, which is all this needs of the wider drive reader.
  readonly unpackArchive: (path: string) => Promise<Result<ArchiveEntries, { readonly kind: string; readonly message: string }>>;
  // Reads a file already on disk, which is what a part taken out of a saved email is by then.
  readonly convertLocal: (path: string) => Promise<Result<string, { readonly kind: string; readonly message: string }>>;
  // How long a path may be as ask-marcel-office-sync writes it. Absent, names are not cut for length.
  readonly pathBudget?: number;
  // Reads the body of a saved mail written in HTML alone. Absent, its HTML is kept as it came.
  readonly htmlToMarkdown?: HtmlToMarkdown;
};

export type ConvertAttachmentInput = {
  readonly messageId: string;
  readonly attachment: MailAttachment;
  readonly folder: string;
  readonly stamp: DocumentStamp;
  readonly maxBytes: number;
  // What to call the file on disk. Given when two different attachments of one conversation share
  // a name, so both are kept rather than one overwriting the other.
  readonly asName?: string;
  // Hand the reading back rather than writing a document to hold it. A picture shown inside a thread
  // carries its own words in the thread, so a second file repeating them is one file too many, and
  // there is no delete to take it away again afterwards.
  readonly textOnly?: boolean;
  // What an embedded email already rendered to. It arrives ready because the caller had to render it
  // to know its content address, an item attachment having no bytes of its own to take one from.
  readonly rendered?: string;
  // The text of the message that carried it, which an invitation often says again.
  readonly mail?: string;
  // The thread has a card of this file from an earlier write, which may hold more than this reading.
  readonly held?: boolean;
};

export type AttachmentOutcome =
  // `primary` is the one file to link a reader to, out of everything the conversion wrote: always
  // the markdown, since that is what carries the text and stamps where its siblings sit, except for
  // an archive, whose entries are many and whose own file is the thing that was sent.
  // `media` names the pictures taken out of a document, which are outputs like any other but are not
  // files the message carried: the document's own markdown links them, so a thread naming them again
  // would put twelve lines in its head for one Word file.
  // `leftOut` says how much of an archive the library read when it read it in part.
  // `tooLarge` names the sheets that are too large for a note.
  // `lost` names what the source refused of a file that landed: the text or the pages of a PDF, the
  // pictures of a document. The thread names it as failed and tries the file again for the rest.
  | {
      readonly kind: 'converted';
      readonly outputs: ReadonlyArray<string>;
      readonly primary: string;
      readonly media: ReadonlyArray<string>;
      readonly leftOut?: ArchiveCut;
      readonly tooLarge?: ReadonlyArray<string>;
      readonly lost?: string;
      // The PDF was kept and nothing can be read out of it.
      readonly damaged?: true;
    }
  | { readonly kind: 'skipped'; readonly reason: SkipReason }
  | { readonly kind: 'failed'; readonly reason: string };

type Context = {
  readonly deps: ConvertAttachmentDeps;
  readonly input: ConvertAttachmentInput;
  readonly name: string;
  readonly lost: string[];
  // Each sheet that a note leaves out, said once in the outcome too.
  readonly tooLarge: string[];
};

// Nothing was written, for the card on disk holds more: the message is what the source refused.
type CardKept = { readonly kind: 'card-kept'; readonly message: string };

// Same rule as a SharePoint file: a password nobody here has is not a reason to ask again.
const failure = (error: MailReaderError | FilesError | CardKept): AttachmentOutcome => {
  if (error.kind === 'protected') return { kind: 'skipped', reason: 'protected' };
  return { kind: 'failed', reason: error.kind === 'card-kept' ? error.message : `${error.kind}: ${error.message}` };
};

const imagesFailed = (context: Context, what: 'pictures' | 'pages', error: MailReaderError): void => {
  context.lost.push(`the ${what} could not be read: ${error.kind}: ${error.message}`);
  context.deps.logger.warn('images.failed', { attachmentId: context.input.attachment.id, filename: context.input.attachment.name, cause: error.kind });
};

// A Word or Excel file keeps no copy you can look at, so a diagram inside one survives nowhere but
// the extraction. A picture read that fails costs the pictures and not the text: the document is the
// point, and what is missing is named so that a later write asks for it again.
const withImages = async (context: Context, body: string): Promise<Result<{ readonly body: string; readonly paths: ReadonlyArray<string> }, FilesError>> => {
  if (!embedsImages(context.name)) return ok({ body, paths: [] });
  const found = await context.deps.reader.attachmentImages(context.input.messageId, context.input.attachment.id);
  if (!found.ok) {
    imagesFailed(context, 'pictures', found.error);
    return ok({ body, paths: [] });
  }
  if (found.value.length === 0) return ok({ body, paths: [] });
  const placed = await placeImages(context.deps, context.input.folder, context.name, found.value);
  return placed.ok ? ok({ body: `${body}${placed.value.section}`, paths: placed.value.paths }) : placed;
};

type WrittenMarkdown = { readonly path: string; readonly media: ReadonlyArray<string>; readonly damaged?: true };

// What a conversion that ended in one markdown file came to: the file, whatever was written before
// it, and the pictures taken out of the document on the way.
const converted_ = (written: WrittenMarkdown, before: ReadonlyArray<string> = []): AttachmentOutcome => ({
  kind: 'converted',
  outputs: [...before, written.path, ...written.media],
  primary: written.path,
  media: written.media,
  ...(written.damaged === undefined ? {} : { damaged: written.damaged }),
});

// A card with the whole text is not written over by a reading that lacks a part of the file.
const wouldLose = async (context: Context, path: string): Promise<boolean> => {
  if (context.lost.length === 0 || context.input.held !== true) return false;
  const card = await context.deps.files.readText(path);
  return card.ok && holdsWholeText(card.value);
};

const writeMarkdown = async (context: Context, stamp: DocumentStamp, body: string): Promise<Result<WrittenMarkdown, FilesError | CardKept>> => {
  const pictures = await withImages(context, body);
  if (!pictures.ok) return pictures;
  const path = `${context.input.folder}/${context.name}.md`;
  if (await wouldLose(context, path)) return err({ kind: 'card-kept', message: context.lost.join('; ') });
  const written = await context.deps.files.writeText(path, kbDocument(stamp, pictures.value.body));
  return written.ok ? ok({ path, media: pictures.value.paths }) : written;
};

const asMarkdown = async (context: Context): Promise<AttachmentOutcome> => {
  const converted = await context.deps.reader.attachmentMarkdown(context.input.messageId, context.input.attachment.id);
  if (!converted.ok) return failure(converted.error);
  const body = converted.value.trim().length === 0 ? NO_TEXT_NOTE : converted.value;
  context.tooLarge.push(...largeSheets(body));
  return context.tooLarge.length === 0 ? writeAlone(context, body) : writeWithFile(context, body);
};

const writeAlone = async (context: Context, body: string): Promise<AttachmentOutcome> => {
  const written = await writeMarkdown(context, context.input.stamp, body);
  return written.ok ? converted_(written.value) : failure(written.error);
};

// A CSV whose table is too large for its note is kept beside it, for the table is nowhere else.
const writeWithFile = async (context: Context, body: string): Promise<AttachmentOutcome> => {
  const raw = await context.deps.reader.attachmentBytes(context.input.messageId, context.input.attachment.id);
  if (!raw.ok) {
    context.lost.push(`the file could not be kept: ${raw.error.kind}: ${raw.error.message}`);
    return writeAlone(context, body);
  }
  const rawPath = `${context.input.folder}/${context.name}`;
  const wroteRaw = await context.deps.files.writeBytes(rawPath, raw.value);
  if (!wroteRaw.ok) return failure(wroteRaw.error);
  const written = await writeMarkdown(context, { ...context.input.stamp, original: `./${context.name}` }, besideTheNote(body));
  return written.ok ? converted_(written.value, [rawPath]) : failure(written.error);
};

const asSlides = async (context: Context): Promise<AttachmentOutcome> => {
  const rendered = await context.deps.reader.attachmentPdf(context.input.messageId, context.input.attachment.id);
  if (!rendered.ok) return failure(rendered.error);
  const pdfPath = `${context.input.folder}/${context.name}.pdf`;
  const wrotePdf = await context.deps.files.writeBytes(pdfPath, rendered.value);
  if (!wrotePdf.ok) return failure(wrotePdf.error);
  const text = await context.deps.reader.attachmentMarkdown(context.input.messageId, context.input.attachment.id);
  if (!text.ok) return failure(text.error);
  const stamp = { ...context.input.stamp, pdf: `./${context.name}.pdf` };
  const written = await writeMarkdown(context, stamp, text.value.trim().length === 0 ? NO_TEXT_NOTE : text.value);
  return written.ok ? converted_(written.value, [pdfPath]) : failure(written.error);
};

// What a conversion that keeps the file itself reads out of it: the text for its document, the stamp,
// and the pictures written beside the document on the way, the pages of a scan.
type Rendering = { readonly text: string; readonly stamp: DocumentStamp; readonly media?: ReadonlyArray<string>; readonly damaged?: true };

const rawAndMarkdown = async (context: Context, body: (rawPath: string) => Promise<Result<Rendering, FilesError>>): Promise<AttachmentOutcome> => {
  const raw = await context.deps.reader.attachmentBytes(context.input.messageId, context.input.attachment.id);
  if (!raw.ok) return failure(raw.error);
  const rawPath = `${context.input.folder}/${context.name}`;
  const wroteRaw = await context.deps.files.writeBytes(rawPath, raw.value);
  if (!wroteRaw.ok) return failure(wroteRaw.error);
  const reading = await body(rawPath);
  if (!reading.ok) return failure(reading.error);
  const rendered = reading.value;
  // The file itself is the only output, and it is its own primary: there is no document for a
  // caller to be pointed at, only the picture.
  if (context.input.textOnly === true) return { kind: 'converted', outputs: [rawPath], primary: rawPath, media: [] };
  const written = await writeMarkdown(context, rendered.stamp, rendered.text);
  return written.ok ? converted_({ ...written.value, media: [...written.value.media, ...(rendered.media ?? [])], damaged: rendered.damaged }, [rawPath]) : failure(written.error);
};

type PdfText = { readonly body: string; readonly media?: ReadonlyArray<string>; readonly damaged?: true };

// A PDF with a text layer yields it straight. One without (a scan) holds pictures of its pages, so the
// pages are taken out and linked below the note, the way a library keeps a scan. A PDF whose pages do
// not come back keeps the note alone.
const pdfPages = async (context: Context, note: string): Promise<Result<PdfText, FilesError>> => {
  const damaged = note === DAMAGED_PDF_NOTE;
  const pages = await context.deps.reader.attachmentImages(context.input.messageId, context.input.attachment.id);
  // The pages of a damaged PDF that are refused for good are what the note says already.
  if (!pages.ok && !(damaged && pages.error.kind === 'permanent')) imagesFailed(context, 'pages', pages.error);
  if (pages.ok && pages.value.length > 0) {
    const placed = await placeImages(context.deps, context.input.folder, context.name, pages.value);
    return placed.ok ? ok({ body: `${note}${placed.value.section}`, media: placed.value.paths }) : placed;
  }
  return ok({ body: note, ...(damaged ? { damaged } : {}) });
};

const pdfText = async (context: Context, extracted: string): Promise<Result<PdfText, FilesError>> =>
  extracted.trim().length > 0 ? ok({ body: extracted }) : pdfPages(context, SCANNED_PDF_NOTE);

// `unrenderable` is the source saying that the PDF has no text layer, and `protected` that a password
// closes it, which no later try changes: the PDF lands, its note says so, and it is no failure. Any other
// refusal says nothing about the PDF: it lands to be opened, its text is named as missing, and a later
// write asks again.
const readPdf = async (context: Context, text: Result<string, MailReaderError>): Promise<Result<PdfText, FilesError>> => {
  if (text.ok) return pdfText(context, text.value);
  if (text.error.kind === 'unrenderable') return pdfPages(context, isDamagedPdf(text.error.message) ? DAMAGED_PDF_NOTE : SCANNED_PDF_NOTE);
  if (text.error.kind === 'protected') return ok({ body: PROTECTED_PDF_NOTE });
  context.lost.push(`the text could not be read: ${text.error.kind}: ${text.error.message}`);
  return ok({ body: PDF_TEXT_REFUSED_NOTE });
};

const asPdf = async (context: Context): Promise<AttachmentOutcome> =>
  rawAndMarkdown(context, async () => {
    const text = await context.deps.reader.attachmentMarkdown(context.input.messageId, context.input.attachment.id);
    const read = await readPdf(context, text);
    return read.ok ? ok({ text: read.value.body, stamp: { ...context.input.stamp, pdf: `./${context.name}` }, media: read.value.media, damaged: read.value.damaged }) : read;
  });

// A picture is kept as it came, with a note in place of text.
const asImage = async (context: Context): Promise<AttachmentOutcome> =>
  rawAndMarkdown(context, async () => ok({ text: PICTURE_NOTE, stamp: { ...context.input.stamp, image: `./${context.name}` } }));

// A workbook is read for its cell text and kept as it came, because the reading is all the markdown
// can hold: a formula, a second sheet and a chart are in the file and nowhere else. The text is
// asked for first, so a refused conversion is reported rather than written down as an empty note.
const asSpreadsheet = async (context: Context): Promise<AttachmentOutcome> => {
  const text = await context.deps.reader.attachmentMarkdown(context.input.messageId, context.input.attachment.id);
  if (!text.ok) return failure(text.error);
  context.tooLarge.push(...largeSheets(text.value));
  return rawAndMarkdown(context, async () =>
    ok({
      text: text.value.trim().length === 0 ? NO_TEXT_NOTE : besideTheNote(text.value),
      stamp: { ...context.input.stamp, original: `./${context.name}` },
    })
  );
};

const asVector = async (context: Context): Promise<AttachmentOutcome> =>
  rawAndMarkdown(context, async () => ok({ text: VECTOR_NOTE, stamp: { ...context.input.stamp, image: `./${context.name}` } }));

// Each file a saved email carried, written as it was and read where the library can read it. A kind
// it refuses keeps the file and loses only the text, the same bargain a picture in a document gets.
// `convert-local-file-to-markdown` refuses an image outright: "png is an image, read the file
// directly with a vision-capable model". So a picture is kept and shown, for such a reader to open.

type WrittenParts = { readonly paths: ReadonlyArray<string>; readonly carried: ReadonlyArray<CarriedPart> };

const writeParts = async (context: Context, folder: string, parts: ReadonlyArray<MimePart>): Promise<Result<WrittenParts, FilesError>> => {
  const paths: string[] = [];
  const carried: CarriedPart[] = [];
  for (const part of parts) {
    const name = fitSegment(folder, safeSegment(part.name), context.deps.pathBudget);
    const path = `${folder}/${name}`;
    const wrote = await context.deps.files.writeBytes(path, part.bytes);
    if (!wrote.ok) return wrote;
    paths.push(path);
    const picture = part.contentType.startsWith('image/');
    const text = await carriedText({ localMarkdown: context.deps.convertLocal, localArchive: context.deps.unpackArchive }, path);
    if (text.ok) {
      const wroteText = await context.deps.files.writeText(`${path}.md`, kbDocument({ ...context.input.stamp, original: `./${name}` }, besideTheNote(text.value)));
      context.tooLarge.push(...largeSheets(text.value).map((sheet) => `${part.name}: ${sheet}`));
      if (!wroteText.ok) return wroteText;
      paths.push(`${path}.md`);
    }
    carried.push({ name, opens: text.ok ? `${name}.md` : name, picture });
  }
  return ok({ paths, carried });
};

// A saved email is a folder like an archive is. The library has no parser for one, so the message is
// read here and every file it carried is taken out of the base64 it travelled in, rather than left
// sitting in the middle of the text where nothing can read it and everything has to scroll past it.
const asMessage = async (context: Context): Promise<AttachmentOutcome> => {
  const raw = await context.deps.reader.attachmentBytes(context.input.messageId, context.input.attachment.id);
  if (!raw.ok) return failure(raw.error);
  const folder = `${context.input.folder}/${safeSegment(context.name.slice(0, context.name.lastIndexOf('.')))}`;
  const read = readMime(byteString(raw.value));
  // The parts are written FIRST now, because the document standing for the message has to name them
  // and cannot until it knows which of them the converter managed to read.
  const carried = await writeParts(context, folder, read.parts);
  if (!carried.ok) return failure(carried.error);
  const message = `${folder}/${context.name}.md`;
  const text = await savedMailText(read, context.deps.htmlToMarkdown);
  const body = text.trim().length === 0 && carried.value.carried.length === 0 ? NO_TEXT_NOTE : savedMailBody(text, carried.value.carried);
  const wrote = await context.deps.files.writeText(message, kbDocument(context.input.stamp, body));
  return wrote.ok ? { kind: 'converted', outputs: [message, ...carried.value.paths], primary: message, media: [] } : failure(wrote.error);
};

// An archive is kept as it came and also unpacked, one markdown file per document inside, so a
// contract sent as a zip is as readable as one sent on its own.
const asArchive = async (context: Context): Promise<AttachmentOutcome> => {
  const raw = await context.deps.reader.attachmentBytes(context.input.messageId, context.input.attachment.id);
  if (!raw.ok) return failure(raw.error);
  const folder = `${context.input.folder}/${safeSegment(context.name.slice(0, context.name.lastIndexOf('.')))}`;
  const archivePath = `${folder}/${context.name}`;
  const wroteRaw = await context.deps.files.writeBytes(archivePath, raw.value);
  if (!wroteRaw.ok) return failure(wroteRaw.error);
  const entries = await context.deps.unpackArchive(archivePath);
  if (!entries.ok) return { kind: 'failed', reason: `${entries.error.kind}: ${entries.error.message}` };
  return writeArchiveEntries(context, folder, archivePath, entries.value);
};

const writeArchiveEntries = async (context: Context, folder: string, archivePath: string, entries: ArchiveEntries): Promise<AttachmentOutcome> => {
  const outputs: string[] = [archivePath];
  const placed = placeMembers(folder, entries, context.deps.pathBudget);
  const files = new Map(placed.map((member) => [member.entry.path, member.file]));
  for (const { entry, file } of placed) {
    const stamp = { ...context.input.stamp, zipEntry: entry.path };
    context.tooLarge.push(...largeSheets(entry.text ?? '').map((sheet) => `${entry.path}: ${sheet}`));
    // A page someone saved out of Outlook and zipped keeps each link Outlook wrapped, and the wrapper
    // comes off as it does in the mail itself. A link to another member leads to the file written for it.
    const written = await context.deps.files.writeText(file, kbDocument(stamp, linkMembers(unwrapSafelinks(entry.text ?? entry.note ?? NO_TEXT_NOTE), entry.path, files)));
    if (!written.ok) return failure(written.error);
    outputs.push(file);
  }
  // The manifest, and what a reader is sent to. An archive's `primary` used to be the archive
  // itself, so a thread linked its reader at a binary; this is the document that says what is
  // inside without unzipping, and for a folder of photographs it is the contact sheet: every
  // member on one line with the text read out of it, rather than the same text scattered across
  // forty files that have to be opened one at a time.
  const manifestPath = `${context.input.folder}/${context.name}.md`;
  const manifest = await context.deps.files.writeText(manifestPath, renderZipManifest(context.name, entries, entries.totalEntries));
  if (!manifest.ok) return failure(manifest.error);
  const leftOut = entries.totalEntries === undefined ? {} : { leftOut: { read: entries.length, total: entries.totalEntries } };
  return { kind: 'converted', outputs: [...outputs, manifestPath], primary: manifestPath, media: [], ...leftOut };
};

// An invitation is read rather than kept. The library has no iCalendar parser and passes the file
// through as text, which is where the reading starts: a handful of fields out of a file that is
// otherwise daylight-saving rules, vendor properties, and often the text of the mail itself again.
const asCalendar = async (context: Context): Promise<AttachmentOutcome> => {
  const passed = await context.deps.reader.attachmentMarkdown(context.input.messageId, context.input.attachment.id);
  if (!passed.ok) return failure(passed.error);
  const read = renderCalendar(passed.value, context.input.mail);
  const written = await writeMarkdown(context, context.input.stamp, read.length === 0 ? NO_TEXT_NOTE : read);
  return written.ok ? converted_(written.value) : failure(written.error);
};

// The same reading a shortcut in a library gets: the address it opens, as a link.
const asShortcut = async (context: Context): Promise<AttachmentOutcome> => {
  const raw = await context.deps.reader.attachmentBytes(context.input.messageId, context.input.attachment.id);
  if (!raw.ok) return failure(raw.error);
  const body = shortcutLink(context.name, new TextDecoder().decode(raw.value)) ?? NO_TEXT_NOTE;
  const written = await writeMarkdown(context, context.input.stamp, body);
  return written.ok ? converted_(written.value) : failure(written.error);
};

// An email attached to an email is not a file to convert: Graph answers a request for its bytes
// with the item itself, and the library renders it from the message instead. Its name carries no
// extension either, so the routing that reads one has nothing to go on and is not consulted.
const asEmbeddedMail = async (context: Context): Promise<AttachmentOutcome> => {
  const rendered = context.input.rendered ?? '';
  context.tooLarge.push(...largeSheets(rendered));
  const written = await writeMarkdown(context, context.input.stamp, rendered.trim().length === 0 ? NO_TEXT_NOTE : rendered);
  return written.ok ? converted_(written.value) : failure(written.error);
};

const CONVERTERS: Readonly<Record<ConversionRoute, (context: Context) => Promise<AttachmentOutcome>>> = {
  document: asMarkdown,
  spreadsheet: asSpreadsheet,
  message: asMessage,
  calendar: asCalendar,
  shortcut: asShortcut,
  slides: asSlides,
  'legacy-slides': asSlides,
  pdf: asPdf,
  image: asImage,
  vector: asVector,
  archive: asArchive,
};

export type ConvertAttachment = (input: ConvertAttachmentInput) => Promise<AttachmentOutcome>;

// The thread fits the name it gives a file for one copy in the folder. A saved email and an archive
// stand in their path under the name twice, so those two are fitted again for both copies; every
// other kind keeps the name the thread recorded.
const nameFor = (deps: ConvertAttachmentDeps, input: ConvertAttachmentInput, route: ConversionRoute): string => {
  const named = safeSegment(input.asName ?? input.attachment.name);
  return nameCopies(route) === 1 ? named : fitSegment(input.folder, named, deps.pathBudget, nameCopies(route));
};

const convertWith = async (context: Omit<Context, 'name'>): Promise<AttachmentOutcome> => {
  const { deps, input } = context;
  if (input.attachment.kind === 'item') return asEmbeddedMail({ ...context, name: safeSegment(input.asName ?? input.attachment.name) });
  const decision = planFile({ name: input.attachment.name, size: input.attachment.size }, input.maxBytes);
  if (decision.kind === 'skip') return { kind: 'skipped', reason: decision.reason };
  return CONVERTERS[decision.route]({ ...context, name: nameFor(deps, input, decision.route) });
};

export const createConvertAttachment =
  (deps: ConvertAttachmentDeps): ConvertAttachment =>
  async (input) => {
    const lost: string[] = [];
    const tooLarge: string[] = [];
    const outcome = await convertWith({ deps, input, lost, tooLarge });
    if (outcome.kind !== 'converted') return outcome;
    return { ...outcome, ...(lost.length > 0 ? { lost: lost.join('; ') } : {}), ...(tooLarge.length > 0 ? { tooLarge } : {}) };
  };
