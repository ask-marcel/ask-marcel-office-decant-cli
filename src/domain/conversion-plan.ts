// What a file found in SharePoint turns into on disk. Purely a decision: the route names how the
// bytes are obtained, the outputs name every file the sync will write for it.
export type ConversionRoute = 'document' | 'spreadsheet' | 'calendar' | 'shortcut' | 'message' | 'slides' | 'legacy-slides' | 'pdf' | 'archive' | 'image' | 'vector';

export type OutputRole = 'markdown' | 'pdf' | 'raw' | 'archive-folder';

export type PlannedOutput = { readonly relName: string; readonly role: OutputRole };

export type FileDecision =
  | { readonly kind: 'skip'; readonly reason: 'unsupported-type' | 'too-large' | 'lock-file' }
  | { readonly kind: 'process'; readonly route: ConversionRoute; readonly outputs: ReadonlyArray<PlannedOutput> };

export type PlannedFile = { readonly name: string; readonly size: number };

// A map, because the key set is open: any extension not listed here is one we do not handle. An
// object would also answer for `constructor` and `__proto__`, which every object has, with a route
// that no converter takes, and that stopped the run.
// A Loop page (`.loop`, and the same page under its older `.fluid` name, and a `.whiteboard`) holds
// no body of its own: the text lives in the Fluid service and Graph renders it on request. It is a
// document all the same, because the reader asks Graph for that rendering and hands back markdown.
const ROUTE_BY_EXTENSION: ReadonlyMap<string, ConversionRoute> = new Map(
  Object.entries<ConversionRoute>({
    csv: 'document',
    doc: 'document',
    docm: 'document',
    docx: 'document',
    fluid: 'document',
    htm: 'document',
    html: 'document',
    json: 'document',
    log: 'document',
    loop: 'document',
    md: 'document',
    msg: 'document',
    odp: 'document',
    odt: 'document',
    // A SARIF report is JSON, which the converter already passes through as text.
    sarif: 'document',
    txt: 'document',
    whiteboard: 'document',
    xml: 'document',
    yaml: 'document',
    yml: 'document',
    // A workbook is kept as it came as well as read. The conversion yields cell text and nothing else,
    // so formulas, several sheets, formatting and charts survive nowhere but the file itself.
    ods: 'spreadsheet',
    xls: 'spreadsheet',
    xlsm: 'spreadsheet',
    xlsx: 'spreadsheet',
    // A saved email is a folder like an archive is: the message it holds, and every file it carried
    // taken out of the base64 it travelled in rather than left sitting in the middle of the text.
    eml: 'message',
    // An invitation is read rather than kept: what a reader wants of it is a handful of fields, and
    // the file around them is daylight-saving rules and vendor properties.
    ics: 'calendar',
    // A Windows shortcut is a few lines naming where it goes. Somebody put it in the library as a link,
    // so it is read for that address rather than reported as a kind nothing reads.
    url: 'shortcut',
    pptm: 'slides',
    pptx: 'slides',
    ppt: 'legacy-slides',
    rtf: 'legacy-slides',
    pdf: 'pdf',
    zip: 'archive',
    bmp: 'image',
    gif: 'image',
    heic: 'image',
    jpeg: 'image',
    jpg: 'image',
    png: 'image',
    tif: 'image',
    tiff: 'image',
    webp: 'image',
    svg: 'vector',
  })
);

// A leading dot names a hidden file, so `.docx` has no extension: it is a file called `.docx`.
// Outlook does not clean an attachment name the way SharePoint does, so `Budget.xlsx ` arrives with
// its space and would name a kind nothing handles. Trimmed here rather than at every call, the way
// `safeSegment` already trims the name it writes to disk.
export const extensionOf = (name: string): string | undefined => {
  const lastDot = name.lastIndexOf('.');
  const found = lastDot <= 0 ? '' : name.slice(lastDot + 1).trim();
  return found.length === 0 ? undefined : found.toLowerCase();
};

const outputsFor = (route: ConversionRoute, name: string): ReadonlyArray<PlannedOutput> => {
  if (route === 'slides')
    return [
      { relName: `${name}.md`, role: 'markdown' },
      { relName: `${name}.pdf`, role: 'pdf' },
    ];
  if (route === 'legacy-slides')
    return [
      { relName: `${name}.pdf`, role: 'pdf' },
      { relName: `${name}.md`, role: 'markdown' },
    ];
  if (route === 'archive' || route === 'message') return [{ relName: name, role: 'archive-folder' }];
  if ((route === 'document' && !keepsOriginal(name)) || route === 'calendar' || route === 'shortcut') return [{ relName: `${name}.md`, role: 'markdown' }];
  return [
    { relName: name, role: 'raw' },
    { relName: `${name}.md`, role: 'markdown' },
  ];
};

// A note cannot hold all of a Word file: a chart, a formula, or whether a box is ticked. So the file stays
// beside its note. The other files of the same route are text, and all of it is in the note.
const WORD: ReadonlySet<string> = new Set(['doc', 'docm', 'docx']);

export const keepsOriginal = (name: string): boolean => WORD.has(extensionOf(name) ?? '');

export const isWorkbook = (name: string): boolean => ROUTE_BY_EXTENSION.get(extensionOf(name) ?? '') === 'spreadsheet';

// How many times a route writes the name of the file along one path. A saved email and an archive
// unpack into a folder named for the file, with the note or the archive inside it under the name
// again, so the room for the name is counted for both.
export const nameCopies = (route: ConversionRoute): number => (route === 'message' || route === 'archive' ? 2 : 1);

// The kinds whose pictures are worth taking out of them: only the ones whose diagrams you can
// look at in Office alone, a Word or an Excel file. A PDF is written beside its markdown and a deck is rendered to one, so their pictures are
// already on disk in openable form; pulling them out again duplicates what is there and costs the
// most where it buys the least (one 14 MB manual answered with 172 images, tens of minutes of
// reading). The legacy binary formats are refused by the source, so asking spends a round trip to
// be told no, and a plain-text kind has nothing embedded to ask about at all.
const EMBEDS_IMAGES: ReadonlySet<string> = new Set(['docm', 'docx', 'xlsm', 'xlsx']);

export const embedsImages = (name: string): boolean => {
  const extension = extensionOf(name);
  return extension !== undefined && EMBEDS_IMAGES.has(extension);
};

// The kinds whose pictures a library gives in their place in the text: a Word document. Excel gives no
// place for its pictures, so a workbook in a library is still asked for them apart. A mail attachment
// is converted by a call that cannot give them in the text, so it is asked apart as well.
const PICTURES_IN_TEXT: ReadonlySet<string> = new Set(['docm', 'docx']);

export const picturesInText = (name: string): boolean => {
  const extension = extensionOf(name);
  return extension !== undefined && PICTURES_IN_TEXT.has(extension);
};

// Office writes `~$Name.xlsx` beside `Name.xlsx` for as long as the workbook is open, holding the
// editor's name rather than the document. It carries the document's extension and none of its
// content, so the prefix has to be read before the extension is: routed as a workbook it reaches the
// converter, fails as a malformed zip, and comes back on every run thereafter through the retry
// ledger, which is a permanent failure for a file that was never a document.
const LOCK_PREFIX = '~$';

export const planFile = (file: PlannedFile, maxBytes: number): FileDecision => {
  if (file.name.startsWith(LOCK_PREFIX)) return { kind: 'skip', reason: 'lock-file' };
  const extension = extensionOf(file.name);
  if (extension === undefined) return { kind: 'skip', reason: 'unsupported-type' };
  const route = ROUTE_BY_EXTENSION.get(extension);
  if (route === undefined) return { kind: 'skip', reason: 'unsupported-type' };
  if (file.size > maxBytes) return { kind: 'skip', reason: 'too-large' };
  return { kind: 'process', route, outputs: outputsFor(route, file.name) };
};
