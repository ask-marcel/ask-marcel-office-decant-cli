import { describe, expect, it } from 'bun:test';
import { besideTheNote, flattenedPage, inPlainWords, isFlattenedNote, largeSheets, oldLosses, quotedPart } from './library-hints.ts';

// The sentences of the library, as version 3.2.0 writes them; `library-words.test.ts` takes them from its commands.
const large = (cells: string, rows: string, columns: string, cap: string): string =>
  `> _Table omitted: this sheet's used range is ~${cells} cells (${rows} rows × ${columns} cols), over the \`--max-cells\` ${cap} render cap. Raise the cap with \`--max-cells <N>\`, with \`--output-path\` to land a large render on disk; a workbook in OneDrive or SharePoint also reads band-by-band through \`get-excel-used-range\`, then \`get-excel-range --address 'A1:Cn'\` per band._`;
const IT_CAME_IN = 'Open it in the mail or the archive that it came in.';

describe('the hints of the library in a note', () => {
  it.each([
    ['60,006', '10,001', '6', '50,000'],
    ['60.006', '10.001', '6', '50.000'],
    ['60 006', '10 001', '6', '50 000'],
    ['60 006', '10 001', '6', '50 000'],
  ])('a sheet of %s cells is said to be too large, with its size, however the computer writes a number', (cells, rows, columns, cap) => {
    expect(inPlainWords(large(cells, rows, columns, cap))).toBe(
      `_This sheet is too large for this note: about ${cells} cells (${rows} rows, ${columns} columns). Open the file itself to read it._`
    );
  });

  it('each large sheet of a workbook is said for itself, and the sheet between them stays', () => {
    const text = `## A\n\n${large('60,006', '10,001', '6', '50,000')}\n\n## B\n\n| Venue |\n\n## C\n\n${large('70,007', '10,001', '7', '50,000')}`;

    expect(inPlainWords(text)).toBe(
      '## A\n\n_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._\n\n## B\n\n| Venue |\n\n## C\n\n_This sheet is too large for this note: about 70,007 cells (10,001 rows, 7 columns). Open the file itself to read it._'
    );
  });

  it.each([
    [
      'png is an image — extract it from the archive/message first (for a mail or a forwarded mail, `extract-mail-attachment-images` returns it), then read it with a vision-capable model',
      `This png file is a picture, so it has no text here. ${IT_CAME_IN}`,
    ],
    [
      'pdf has no extractable text layer (scanned / image-only) — extract it from the archive/message first (for a mail or a forwarded mail, `extract-mail-attachment-images --pages` returns its page images), then read it with a vision-capable model',
      `This PDF has no text layer: its pages are pictures. ${IT_CAME_IN}`,
    ],
    [
      'ppt (legacy PowerPoint, OLE binary) has no markdown path — extract it, convert it to PDF first (e.g. upload to OneDrive and use `download-drive-item-as-pdf`), then read it with a vision model',
      `The text of an old PowerPoint file (ppt) cannot be read here. ${IT_CAME_IN}`,
    ],
  ])('a file inside a mail or an archive that gives no text says so in plain words, each time: %s', (hint, said) => {
    expect(inPlainWords(`### One\n\n_${hint}_\n\n### Two\n\n_${hint}_`)).toBe(`### One\n\n_${said}_\n\n### Two\n\n_${said}_`);
  });

  it('a large sheet whose size the library says in another way is still said to be too large', () => {
    expect(inPlainWords("> _Table omitted: this sheet's used range is ~many cells._")).toBe('_This sheet is too large for this note. Open the file itself to read it._');
  });

  it('a text of a person stays as it is', () => {
    const text = 'The logo is an image — extract it from the archive.\n\n> _Table omitted: ask me for it._\n\nRun it with `--max-cells 9`.';

    expect(inPlainWords(text)).toBe(text);
  });
});

describe('a web page too large to keep its form', () => {
  const FLAT = 'This page is 1.2 MB, over the 1 MB cap for a markdown render, so it is flattened to plain text: each table row comes out on one line, its cells separated by |.';
  const SAID =
    '_This page is too large to keep its form in this note: the addresses of its links and the texts of its pictures are left out, and each row of a table is one line. Open the file itself to see them._';

  it('is told by what the library says of it, and no other word of the library passes for that', () => {
    expect(isFlattenedNote(FLAT)).toBe(true);
    expect(isFlattenedNote('png is an image')).toBe(false);
    expect(isFlattenedNote('This page is 1.2 MB, over the cap.')).toBe(false);
    expect(isFlattenedNote(`He wrote: ${FLAT}`)).toBe(false);
  });

  it('opens with what it lacks, above its text', () => {
    expect(flattenedPage('Venue | Cost')).toBe(`${SAID}\n\nVenue | Cost`);
  });

  it('that is the text of a mail says so, also beside its note', () => {
    const said = SAID.replace('This page', 'This mail');

    expect(flattenedPage('Venue', 'mail')).toBe(`${said}\n\nVenue`);
    expect(besideTheNote(flattenedPage('Venue', 'mail'))).toBe(`${said.replace('Open the file itself', 'Open the file beside this note')}\n\nVenue`);
  });

  it('that holds no text stays empty, so that its note says that there was none', () => {
    expect(flattenedPage(' \n')).toBe(' \n');
  });

  it('that lies beside its note is named as the place to look', () => {
    expect(besideTheNote(flattenedPage('Venue'))).toBe(`${SAID.replace('Open the file itself', 'Open the file beside this note')}\n\nVenue`);
  });
});

describe('what a note of an earlier version lacks', () => {
  // Not as `String.raw`: Bun writes the dash of such a text as an escape.
  const SENTENCE = 'Quoted reply chain removed — pass --keep-quoted true to include it';
  const PLAIN = `[${SENTENCE}]`;
  const BACKSLASH = '\\';
  const HTML = `_${BACKSLASH}[${SENTENCE}${BACKSLASH}]_`;
  const TABLE = large('60,006', '10,001', '6', '50,000');

  it.each([
    ['the table of a large sheet', `---\nsource: x\n---\n\n## Rows\n\n${TABLE}\n`, ['table']],
    ['the mails that a mail quoted', `Yes, the barn.\n\n${HTML}\n`, ['quoted']],
    ['the mails that a mail of plain text quoted', `Yes, the barn.\n\n${PLAIN}`, ['quoted']],
    ['the mails that a forwarded mail quoted', `> Yes.\n>\n> ${HTML}`, ['quoted']],
    ['the mails of a quote in a list', `-   ${HTML}`, ['quoted']],
    ['the mails of a quote in a numbered list', `1.  ${HTML}`, ['quoted']],
    ['both', `${HTML}\n\n${TABLE}`, ['table', 'quoted']],
  ] as const)('%s is told by the sentence of the library', (_what, note, lacks) => {
    expect(oldLosses(note)).toEqual([...lacks]);
  });

  it.each([
    ['a note of this version', inPlainWords(TABLE)],
    ['a mail that talks of the sentence', `He wrote: ${PLAIN} What is that?`],
    ['a mail that ends with the sentence', `He wrote: ${PLAIN}`],
    ['a mail that talks of the table', `I read "${TABLE}" there.`],
    ['an empty note', ''],
  ])('%s lacks nothing', (_what, note) => {
    expect(oldLosses(note)).toStrictEqual([]);
  });
});

describe('the earlier mails that a file quotes', () => {
  it.each(['Venue.eml', 'Venue.MSG', 'Files.zip'])('are asked for in %s', (name) => {
    expect(quotedPart(name)).toEqual({ keepQuoted: 'true' });
  });

  it.each(['Budget.xlsx', 'Notes.msg.docx', 'eml'])('are not asked for in %s, which is no mail and holds none', (name) => {
    expect(quotedPart(name)).toEqual({});
  });
});

describe('the sheets that a note leaves out', () => {
  const ROWS = inPlainWords(large('60 006', '10 001', '6', '50 000'));

  it('are named by their sheet, a table with no sheet as the table', () => {
    expect(largeSheets(`## Plan\n\n| A |\n\n## Rows\n\n${ROWS}\n\n## Costs\n\n${ROWS}`)).toEqual(['the sheet Rows (about 60 006 cells)', 'the sheet Costs (about 60 006 cells)']);
    expect(largeSheets(`### Seats.csv\n\n${ROWS}`)).toEqual(['the sheet Seats.csv (about 60 006 cells)']);
    expect(largeSheets(ROWS)).toEqual(['the table (about 60 006 cells)']);
    expect(largeSheets('_This sheet is too large for this note. Open the file itself to read it._')).toEqual(['the table']);
  });

  it('are none in a text that only talks of one', () => {
    expect(largeSheets(`He wrote: ${ROWS}`)).toHaveLength(0);
    expect(largeSheets(`${ROWS} Is that so?`)).toHaveLength(0);
  });

  it('lead to the file beside the note when it is there, and no other line changes', () => {
    const other = 'Open the file itself to read it.';

    expect(besideTheNote(`${other}\n${ROWS}`)).toBe(`${other}\n${ROWS.replace('the file itself', 'the file beside this note')}`);
  });
});
