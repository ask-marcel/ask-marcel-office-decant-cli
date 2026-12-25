import { describe, expect, it } from 'bun:test';
import { explained } from './person-lines.ts';
import type { Explained } from './person-lines.ts';

const QUOTED = '[Quoted reply chain removed — pass --keep-quoted true to include it]';
const SHEET =
  "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the `--max-cells` 50,000 render cap. Raise the cap with `--max-cells <N>`, with `--output-path` to land a large render on disk; a workbook in OneDrive or SharePoint also reads band-by-band through `get-excel-used-range`, then `get-excel-range --address 'A1:Cn'` per band._";
const IN_A_LIST = `- Big.csv — ${SHEET.slice(0, 120)}…`;

const NOTHING = { isWhole: true, end: '' };
const COPY_ONLY = { isWhole: false, end: '' };
const below = (...lines: ReadonlyArray<string>): Explained => ({ isWhole: false, end: lines.join('\n') });
const told = (old: ReadonlyArray<string>, now: ReadonlyArray<string>): Explained => explained(old.join('\n'), now.join('\n'));

const BUSY = ['throttled: busy'];

describe('a line that names a file which version 0.3.0 left out', () => {
  it.each([
    ['- [a.csv](t/a.csv) (10 B), throttled: busy', '- [a.csv](t/a.csv) (10 B)'],
    ['- [a.csv](t/a.csv) (10 B), throttled: busy ', '- [a.csv](t/a.csv) (10 B), throttled: busy'],
    ['- [a.csv](t/a.csv) (10 B), throttled: busy', '- [a.csv](t/a.csv) (10 B), transient: other words'],
    ['- [a.csv](t/a.csv.md): throttled: busy', '- [a.csv](t/a.csv.md): transient: other words'],
    ['- [a.csv](t/a.csv.md): throttled: busy', '- [a.csv](t/a.csv.md)'],
    ['- [a.csv](t/a.csv.md)', '- [a.csv](t/a.csv.md): write-failed: other words'],
    ['- [a b](<t/a b.md>) (10 B)', '- [a b](<t/a b.md>) (10 B), write-failed: other words'],
  ])('is of the tool with no reason or another one in the new text: %s and %s', (old, now) => {
    expect(explained(`Yes.\n${old}`, `Yes.\n${now}`, BUSY)).toEqual(NOTHING);
  });

  it.each([
    ['- a.csv, throttled: busy says Ben', '- a.csv, transient: other words'],
    ['- a.csv says Ben, throttled: busy', '- a.csv, transient: other words'],
    ['- a.csv, throttled: busy', '- a.csv and more, transient: other words'],
    ['- a.csv, late', '- a.csv, transient: other words'],
    ['- [a.csv](t/a.csv.md) says Ben', '- [a.csv](t/a.csv.md) says Ben, transient: other words'],
    ['- [a.csv](t/a.csv.md)', '- [b.csv](t/b.csv.md): transient: other words'],
    ['Ask Ben', 'Ask Ben, he knows'],
    ['Ask Ben', 'Ask Ben: he knows'],
  ])('is not when somebody wrote in it, or when it names another file: %s and %s', (old, now) => {
    expect(explained(`Yes.\n${old}`, `Yes.\n${now}`, BUSY).isWhole).toBe(false);
  });

  it('leaves the lines below it as somebody wrote them', () => {
    expect(explained('- a.csv, throttled: busy\n\nAsk Ben  \nor Ana', '- a.csv, transient: other words', BUSY)).toEqual(below('Ask Ben  ', 'or Ana'));
  });
});

describe('the lines of an old note that are of its file or of this tool', () => {
  it('are those that the new text has in the same order, whatever it has between them', () => {
    expect(told(['a', 'b', 'a', 'c  '], ['x', 'a', 'b', 'x', 'a', 'c'])).toEqual(NOTHING);
    expect(told([], ['a'])).toEqual(NOTHING);
  });

  it('are those with a wrong sign, where the new text has the right letters', () => {
    expect(told(['Prix \uFFFDt\uFFFD é', '\uFFFD', '| \uFFFD | - |'], ['Prix été é'])).toEqual(NOTHING);
    expect(told(['Prix \uFFFDt\uFFFD ö'], ['Prix été é']).isWhole).toBe(false);
    expect(told(['Prix \uFFFD\uFFFDt'], ['Prix ét'])).toEqual(NOTHING);
    expect(told(['Prix t'], ['Prix été']).isWhole).toBe(false);
  });

  it('are found in a long text also', () => {
    const long = Array.from({ length: 150 }, (_, at) => `line ${at}`);
    expect(told(['line 120', 'line 149'], long)).toEqual(NOTHING);
  });

  it('are the sentences of an older version that a part was left out, and that there is no text', () => {
    expect(told(['Yes.', QUOTED, `> ${QUOTED}`, `_\\${QUOTED.slice(0, -1)}\\]_`], ['Yes.', 'On Friday, Ben wrote:', '> Shall we?'])).toEqual(NOTHING);
    expect(told([SHEET], ['_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._'])).toEqual(NOTHING);
    for (const line of [`- a.eml — Yes. ${QUOTED}`, `- a.eml — Yes. _\\${QUOTED.slice(0, -1)}\\]_`, `- a.eml — Yes. ${QUOTED.slice(0, 20)}…`]) {
      expect(told([line], ['2 files.', '- a.eml — Yes. On Friday, Ben wrote:…'])).toEqual(NOTHING);
      expect(told([line.slice(2)], ['a.eml — Yes. On Friday, Ben wrote:…']).isWhole).toBe(false);
      expect(told([line.replace('Yes.', 'Yes, mine.')], ['- a.eml — Yes. On Friday, Ben wrote:…'])).toEqual(COPY_ONLY);
      expect(told([line.replace('Quoted', 'Quoted mine')], ['- a.eml — Yes. On Friday, Ben wrote:…'])).toEqual(COPY_ONLY);
    }
    expect(told([IN_A_LIST], ['- Big.csv — _This sheet is too large_'])).toEqual(NOTHING);
    expect(told(['_No text could be read from this file. Open the file beside this note._'], ['4 files.'])).toEqual(NOTHING);
    expect(
      told(['_This sheet is too large for this note. Open the file itself to read it._'], ['_This sheet is too large for this note. Open the file beside this note to read it._'])
    ).toEqual(NOTHING);
  });
});

describe('a line that a list has for a file', () => {
  it('is the same when the file has a note now', () => {
    expect(told(['- [a.xml](a.xml)'], ['- [a.xml](a.xml.md)'])).toEqual(NOTHING);
    for (const [old, now] of [
      ['mine - [a.xml](a.xml)', 'mine - [a.xml](a.xml.md)'],
      ['- [a.xml](a.xml) 1', '- [a.xml](a.xml.md) 1'],
      ['- [a.xml](a.xml)', '- [b.xml](a.xml.md)'],
    ] as const)
      expect(told([old], [now]).isWhole).toBe(false);
  });
});

describe('the lines of an old note that are of a person', () => {
  it('go below the new text, as they were, when they stand below the last line of the file', () => {
    expect(told(['a', 'b', '', 'mine', '', '- [x](x.md)  ', 'last'], ['a', 'b', 'c'])).toEqual(below('mine', '', '- [x](x.md)  ', 'last'));
    expect(told(['a', QUOTED, 'mine'], ['a', 'On Friday, Ben wrote:'])).toEqual(below('mine'));
    expect(told(['mine'], ['é'])).toEqual(below('mine'));
  });

  it('are only in the copy when they stand above a line of the file, with those below it still taken over', () => {
    expect(told(['mine', 'a', 'also mine', 'b'], ['a', 'b'])).toEqual(COPY_ONLY);
    expect(told(['mine', 'a', 'b', 'last'], ['a', 'b'])).toEqual(below('last'));
    expect(told(['b', 'mine', 'a', 'last'], ['a', 'b'])).toEqual(COPY_ONLY);
  });

  it('are only in the copy when one of them is in the file too, since nobody can tell whose the others are', () => {
    expect(told(['c', 'a', 'b'], ['a', 'b', 'c'])).toEqual(COPY_ONLY);
    expect(told(['a', 'mine', 'a'], ['a', 'b'])).toEqual(COPY_ONLY);
    expect(told(['é', 'è'], ['e', 'è', 'é'])).toEqual(COPY_ONLY);
  });

  it('are only in the copy when they can be the last line of the file with a word changed, added or taken out', () => {
    for (const line of [
      'We start, says Ben, on Monday.',
      'We start on Tuesday.',
      'We start',
      'We start on Monday. Ben says that this is too late for all of us.',
      'We  start on Monday',
    ])
      expect(told(['a', line], ['a', 'We start on Monday.'])).toEqual(COPY_ONLY);
    for (const line of ['We', 'Ask Ben on it', '| - | b |']) expect(told(['a', line], ['a', 'We start on Monday.'])).toEqual(below(line));
    expect(told(['a', 'Yes, on Friday then'], ['a', 'Yes, on'])).toEqual(COPY_ONLY);
    expect(told(['a', 'Yes, on the next Friday'], ['a', 'Yes, on'])).toEqual(below('Yes, on the next Friday'));
    expect(told(['a', 'Ask Ben', 'We start on Tuesday.'], ['a', 'We start on Monday.', 'Bring the plan.'])).toEqual(COPY_ONLY);
  });

  it('go below it when they are like a line that the old note has too, or have no word in common', () => {
    expect(told(['We start on Monday.', 'We start on Tuesday.'], ['We start on Monday.'])).toEqual(below('We start on Tuesday.'));
    expect(told(['a', '?'], ['a', '!'])).toEqual(below('?'));
  });

  it('are only in the copy when they have an old sentence, a wrong sign or a tag, which must not come into the new text', () => {
    for (const line of [`${QUOTED} mine`, SHEET.replace('range', 'range, mine,'), `${IN_A_LIST} mine`, 'mine \uFFFD', '<b>mine</b>', '<br>', '<!-- mine -->'])
      expect(told(['a', line], ['a'])).toEqual(COPY_ONLY);
  });

  it('are only in the copy when there are too many to compare', () => {
    const lines = (word: string, count: number): ReadonlyArray<string> => Array.from({ length: count }, (_, at) => `${word} ${word}s ${word}ed ${at}`);
    expect(told(lines('mine', 1001), lines('other', 1000))).toEqual(COPY_ONLY);
    expect(told(lines('mine', 1000), lines('other', 1000)).end).toContain('mine mines mineed 999');
  }, 60_000);
});

describe('a mail or a page that the old note has as raw HTML', () => {
  const HEAD = ['# Offer', '**From:** Ana'];
  const PAGE = ['<html><head><style>p{}</style></head>', '<body><p>The <b>offer</b> of été &amp; more</p>', 'is ready.</body></html>'];
  const NOW = [...HEAD, 'The **offer** of été & more', 'is ready.'];
  const LIST = ['**Carried by this message:**', '- [a.txt](a.txt.md)'];

  it('is of the file, with the lines around it told apart', () => {
    expect(told([...HEAD, ...PAGE], NOW)).toEqual(NOTHING);
    expect(told([...HEAD, ...PAGE], [...NOW, ...LIST])).toEqual(NOTHING);
    expect(told([...HEAD, ...PAGE], ['_This mail is too large to keep its form in this note: the rest._', ...NOW])).toEqual(NOTHING);
    expect(told([...HEAD, ...PAGE], [...HEAD, '_This mail is too large to keep its form in this note: the rest._', ...NOW.slice(2)])).toEqual(NOTHING);
    expect(told([...HEAD, 'mine', ...PAGE, 'Ask Ben'], [...NOW, ...LIST])).toEqual(below('Ask Ben'));
    expect(told([...HEAD, ...PAGE, ...LIST], [...NOW, ...LIST])).toEqual(NOTHING);
    expect(told([...HEAD, 'mine', ...PAGE], NOW)).toEqual(COPY_ONLY);
    expect(told([...HEAD, 'see <b>', ...PAGE, 'Ask Ben'], NOW)).toEqual(below('Ask Ben'));
    expect(told([...HEAD, ...PAGE, 'is it ready'], [...NOW, ...LIST])).toEqual(below('is it ready'));
  });

  it('is none when nothing opens it', () => {
    expect(told(['a', 'b</p>'], ['a', 'b']).isWhole).toBe(false);
  });

  it('is changed when it has a word more, a word less or another letter', () => {
    for (const [one, other] of [
      ['is ready', 'is mine ready'],
      ['offer', 'price'],
      ['more', ''],
      ['été', 'été ö'],
    ] as const)
      expect(told([...HEAD, ...PAGE.map((line) => line.replace(one, other))], NOW).isWhole).toBe(false);
  });

  it('has a copy when somebody wrote a remark into it', () => {
    expect(told([...HEAD, ...PAGE.map((line) => line.replace('is ready', '<!-- Ask Ben --> is ready'))], NOW).isWhole).toBe(false);
  });

  it('is told as one in UTF-16 also', () => {
    expect(told(['\uFFFD\uFFFD<p>Prix</p> <p>5 \uFFFD </p>', 'Ask Ana'], ['Prix', '5 €'])).toEqual(below('Ask Ana'));
  });
});

describe('a table in UTF-16', () => {
  it('has its lines told by the halves of its letters', () => {
    expect(told(['\0a\0b', 'Ask Ana'], ['ab'])).toEqual(below('Ask Ana'));
    for (const line of ['\0a\0x', '\0a\0b\0é']) expect(told([line], ['ab'])).toEqual(COPY_ONLY);
  });
});
