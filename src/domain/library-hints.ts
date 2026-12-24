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

// What a note of an earlier version lacks, by the sentence that the library left in it: the table of a large
// sheet, or the earlier mails that a mail kept as a file quoted. A note of this version holds neither sentence.
export type OldLoss = 'table' | 'quoted';

const QUOTED_LEFT_OUT = /^[>\s]*_?\\?\[Quoted reply chain removed — pass --keep-quoted true to include it\\?\]_?\s*$/;

export const oldLosses = (note: string): ReadonlyArray<OldLoss> => {
  const lines = note.split('\n');
  return [...(lines.some((line) => line.startsWith(LARGE_SHEET)) ? (['table'] as const) : []), ...(lines.some((line) => QUOTED_LEFT_OUT.test(line)) ? (['quoted'] as const) : [])];
};
