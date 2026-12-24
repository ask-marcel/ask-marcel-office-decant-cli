import { renderFrontMatter, withFrontMatter } from './front-matter.ts';

// Where a generated markdown file came from, stamped at its head so an agent reading it later can
// cite the source, judge how fresh it is, and open the PDF, image or workbook sitting beside it.
export type DocumentStamp = {
  readonly source: string;
  readonly site: string;
  readonly library: string;
  readonly path: string;
  // The Graph ids of a file of a library, which stay the same when the file moves in its library.
  readonly itemId?: string;
  readonly driveId?: string;
  readonly lastModified: string;
  readonly syncedAt: string;
  readonly modifiedBy?: string;
  readonly pdf?: string;
  readonly image?: string;
  // The file the text was read out of, where reading it loses what the file holds: a workbook keeps
  // its formulas, sheets and charts nowhere else.
  readonly original?: string;
  readonly zipEntry?: string;
};

// A drive-item source is a real SharePoint/OneDrive link; a mail conversation or linked-drive source
// is a synthetic label (`conversation <id>`, `drive <id>`), never a URL, and is left exactly as
// given. `web=1` opens SharePoint's browser viewer directly rather than prompting for the desktop app.
const withWebParam = (source: string): string => {
  if (!source.startsWith('http://') && !source.startsWith('https://')) return source;
  const url = new URL(source);
  url.searchParams.set('web', '1');
  return url.toString();
};

export const stampOf = (stamp: DocumentStamp): string =>
  renderFrontMatter([
    ['source', withWebParam(stamp.source)],
    ['site', stamp.site],
    ['library', stamp.library],
    ['path', stamp.path],
    ['item_id', stamp.itemId],
    ['drive_id', stamp.driveId],
    ['last_modified', stamp.lastModified],
    ['modified_by', stamp.modifiedBy],
    ['synced_at', stamp.syncedAt],
    ['pdf', stamp.pdf],
    ['image', stamp.image],
    ['original', stamp.original],
    ['zip_entry', stamp.zipEntry],
  ]);

export const kbDocument = (stamp: DocumentStamp, body: string): string => withFrontMatter(stampOf(stamp), body);

// How the converter refuses both.
export const isUnopenedZip = (message: string): boolean => message.startsWith('not a valid zip archive');

export const zipUnreadNote = (reason: string): string => `_This zip could not be read: ${reason}. Open the file beside this note._`;

// A zip that is damaged and one that a password closes are refused in the same words, so the note names both.
export const UNOPENED_ZIP_NOTE = '_This zip could not be opened: it is damaged, or a password closes it. Open the file beside this note._';

// Most notes have no file beside them, and each names where its file came from.
export const NO_TEXT_NOTE = '_No text could be read from this file. Open it at its source, which is named above._';

export const NO_TEXT_IN_ZIP_NOTE = '_No text could be read from this file. Open it in the zip beside this note._';

export const NO_TEXT_BESIDE_NOTE = '_No text could be read from this file. Open the file beside this note._';

// ask-marcel-office-sync tries no reading of a picture, so a note that said no text could be read from it said
// something that did not occur.
export const PICTURE_NOTE = '_ask-marcel-office-sync does not read the text of a picture. Open the file beside this note._';

export const SCANNED_PDF_NOTE = '_This PDF carries no text layer. Open the PDF beside this note with a reader that can see the page._';

// A PDF whose text the source refused for now, which says nothing about whether it has one.
export const PDF_TEXT_REFUSED_NOTE = '_The text of this PDF could not be read. Open the PDF beside this note._';

// A PDF nobody can read without its password. It is kept all the same: its owner can open it.
export const PROTECTED_PDF_NOTE = '_This PDF is protected by a password. Open the file beside this note._';

// A PDF whose structure the converter cannot follow. It says nothing about a text layer.
export const DAMAGED_PDF_NOTE = '_This PDF could not be read: the file seems to be damaged. Open the file beside this note._';

// How the converter says so, where a scan says that the PDF has no text layer.
export const isDamagedPdf = (message: string): boolean => message.startsWith('pdf text extraction failed: ');

// Before 0.4.0 the note of a PDF closed by a password said that it had no text layer.
export const saysNoTextLayer = (body: string): boolean => body.trimEnd().endsWith(SCANNED_PDF_NOTE);

const inItsPlace = (body: string, note: string): string => `${body.trimEnd().slice(0, -SCANNED_PDF_NOTE.length)}${note}`;

// The true sentence in the place of the one that there is no text layer, by the refusal of the converter.
export const saidWhyUnread = (body: string, refusal: { readonly kind: string; readonly message: string }): string => {
  if (!saysNoTextLayer(body)) return body;
  if (refusal.kind === 'protected') return inItsPlace(body, PROTECTED_PDF_NOTE);
  return isDamagedPdf(refusal.message) ? inItsPlace(body, DAMAGED_PDF_NOTE) : body;
};

// The pages of a scan below that sentence. Version 0.3.0 wrote both for a PDF whose text was refused one
// time, and the PDF then has a text all the same.
const SCANNED_PAGES = `${SCANNED_PDF_NOTE}\n\n## Images\n`;

export const showsPages = (body: string): boolean => body.includes(SCANNED_PAGES);

// The text in place of the sentence, above the pages, whose files stay beside the note.
export const saidText = (body: string, text: string): string => {
  const [, pages] = body.trimEnd().split(SCANNED_PDF_NOTE);
  return `${text.trimEnd()}${pages ?? ''}`;
};

export const VECTOR_NOTE = '_This drawing is XML. Open the file beside this note to read it._';

// The text of a deck arrives from the source directly, the picture of its slides only from the
// render the source refused. Saying so beside the text stops a reader hunting for a PDF that was
// never written, and keeps the two reasons apart: this deck was read, its slides were not drawn.
export const NO_SLIDES_NOTE = '_The slides of this deck could not be rendered, so only their text is here. Open the deck at the source to see them._';
