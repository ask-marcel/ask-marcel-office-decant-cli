// The converter speaks to somebody who runs its commands: in place of what it leaves out, it names its own
// options and commands. In a note nobody can use them, so a sentence for the reader of the note takes their
// place.
const LARGE_SHEET = "> _Table omitted: this sheet's used range is ~";
const SHEET_SIZE = /^([^(]+) cells \(([^×]+) rows × ([^)]+) cols\)/;
const NESTED_PICTURE = /([A-Za-z0-9]{1,5}) is an image — extract it from the archive\/message first \(.*?\), then read it with a vision-capable model/g;
const NESTED_SCAN = /pdf has no extractable text layer \(scanned \/ image-only\) — extract it from the archive\/message first \(.*?\), then read it with a vision-capable model/g;
const NESTED_OLD_DECK = /ppt \(legacy PowerPoint, OLE binary\) has no markdown path — extract it, convert it to PDF first \(.*?\), then read it with a vision model/g;

const WHERE_IT_IS = 'Open it in the mail or the archive that it came in.';

// The numbers are written as the computer writes them, so they are taken as they come.
const sheetInWords = (line: string): string => {
  const [, cells, rows, columns] = SHEET_SIZE.exec(line.slice(LARGE_SHEET.length)) ?? [];
  const size = cells === undefined ? '' : `: about ${cells} cells (${rows} rows, ${columns} columns)`;
  return `_This sheet is too large for this note${size}. Open the file itself to read it._`;
};

export const inPlainWords = (text: string): string =>
  text
    .split('\n')
    .map((line) => (line.startsWith(LARGE_SHEET) ? sheetInWords(line) : line))
    .join('\n')
    .replaceAll(NESTED_PICTURE, `This $1 file is a picture, so it has no text here. ${WHERE_IT_IS}`)
    .replaceAll(NESTED_SCAN, `This PDF has no text layer: its pages are pictures. ${WHERE_IT_IS}`)
    .replaceAll(NESTED_OLD_DECK, `The text of an old PowerPoint file (ppt) cannot be read here. ${WHERE_IT_IS}`);

// The same sentence, as `inPlainWords` writes it. It stands under the name of its sheet, and a table with no
// sheets, a CSV, has none. A file that a mail carried stands under a smaller heading with its own name.
const TOO_LARGE = /^_This sheet is too large for this note(?:: about ([^(]+) cells \([^)]+\))?\. Open the file itself to read it\._$/;
const SHEET_NAME = /^###? (.+)$/;

// The sheets that a note leaves out, each as a report names it.
export const largeSheets = (text: string): ReadonlyArray<string> => {
  const lines = text.split('\n').filter((line) => line.trim().length > 0);
  return lines.flatMap((line, at) => {
    const found = TOO_LARGE.exec(line);
    if (found === null) return [];
    const name = SHEET_NAME.exec(lines[at - 1] ?? '')?.[1];
    const sheet = name === undefined ? 'the table' : `the sheet ${name}`;
    return [found[1] === undefined ? sheet : `${sheet} (about ${found[1]} cells)`];
  });
};

// The library flattens a web page over its limit to plain text, and says so apart from the text.
const FLATTENED = /^This page is .* so it is flattened to plain text/;
type Flattened = 'page' | 'mail';
const flattenedSaid = (what: Flattened): string =>
  `_This ${what} is too large to keep its form in this note: the addresses of its links and the texts of its pictures are left out, and each row of a table is one line. Open the file itself to see them._`;
const FLATTENED_SAID: ReadonlyArray<string> = [flattenedSaid('page'), flattenedSaid('mail')];

export const isFlattenedNote = (note: string): boolean => FLATTENED.test(note);

// A page with no text stays empty: its note says that no text could be read, and nothing else.
export const flattenedPage = (text: string, what: Flattened = 'page'): string => (text.trim().length === 0 ? text : `${flattenedSaid(what)}\n\n${text}`);

// For a note that has its file beside it.
export const besideTheNote = (text: string): string =>
  text
    .split('\n')
    .map((line) => (TOO_LARGE.test(line) || FLATTENED_SAID.includes(line) ? line.replace('Open the file itself', 'Open the file beside this note') : line))
    .join('\n');

// A mail that is a file keeps the earlier mails it quotes: no other note has them, where a message of a
// thread is beside the ones it answers. The converter leaves them out unless it is asked, and a zip can hold
// such a mail. Any other kind of file has no such part.
const CAN_HOLD_A_MAIL = /\.(eml|msg|zip)$/i;

export const KEEP_QUOTED = { keepQuoted: 'true' } as const;

export const quotedPart = (name: string): Readonly<Record<string, string>> => (CAN_HOLD_A_MAIL.test(name) ? KEEP_QUOTED : {});

// What a note of an earlier version lacks, by the sentence that the library left in it: the table of a large
// sheet, or the earlier mails that a mail kept as a file quoted. A note of this version holds neither sentence.
export type OldLoss = 'table' | 'quoted';

const QUOTED_LEFT_OUT = /^(?:[>\s]|[-*+]\s|\d+\.\s)*_?\\?\[Quoted reply chain removed — pass --keep-quoted true to include it\\?\]_?\s*$/;

export const oldLosses = (note: string): ReadonlyArray<OldLoss> => {
  const lines = note.split('\n');
  return [...(lines.some((line) => line.startsWith(LARGE_SHEET)) ? (['table'] as const) : []), ...(lines.some((line) => QUOTED_LEFT_OUT.test(line)) ? (['quoted'] as const) : [])];
};
