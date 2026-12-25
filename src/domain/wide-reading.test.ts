import { describe, expect, it } from 'bun:test';
import { isPageOf, isTableOf } from './wide-reading.ts';

const PAGE =
  '\uFFFD\uFFFD<!DOCTYPE html> <title>Page 1</title> <STYLE>p{}</STYLE> <!--[if mso]> a <b>note</b> 12 <![endif]--><!-- --><!---> <h1 class="a">Prix \uFFFDt\uFFFD &eacute;</h1> <p>1 &lt; 2, <a href="https://x.example.com/a">the page</a> S\u0001uvre</p> <ol><li>un</li></ol> <script>var a = 1;</script> <script>var b;</script> <img src="a.png" alt="logo"><img alt="map">';
const TEXT = '# Prix été é\n\n1 < 2, [the page](https://x.example.com/a) œuvre\n\n1.  un\n\n![logo](a.png)[image: map]';

describe('a web page that an older version left as it is written', () => {
  it('has the words of its new reading, in UTF-16 of both byte orders and in any other set', () => {
    expect(isPageOf(PAGE, TEXT)).toBe(true);
    expect(isPageOf('<p>NAX</p>', '\u4E41X')).toBe(true);
    expect(isPageOf('<p>ANX</p>', '\u4E41X')).toBe(true);
    expect(isPageOf('<p>Été 5</p>', 'Été 5')).toBe(true);
    expect(isPageOf('<p>œuvre</p>', 'œuvre')).toBe(true);
  });

  it('has other words when somebody changed one, put one in or took one out', () => {
    for (const page of [
      PAGE.replace('Prix', 'Price'),
      PAGE.replace('un<', 'un, ask Ana<'),
      PAGE.replace('Prix', 'Prix ö'),
      PAGE.replace('un<', '<'),
      PAGE.replace('<title>', ''),
    ]) {
      expect(isPageOf(page, TEXT)).toBe(false);
    }
  });

  it('keeps a word that only looks like the number of a list, and what stands after a head that never closes', () => {
    expect(isPageOf('<p>on 12. May</p><li>ten</li>', 'on 12. May\n\n10. ten')).toBe(true);
    expect(isPageOf('<p>a</p><title>b', 'ab')).toBe(true);
    expect(isPageOf('<p>ab</title>c</p>', 'abc')).toBe(true);
  });

  it('is read in a moment when it opens a script many times and never closes it', () => {
    const started = performance.now();
    isPageOf(`<p></p>${'<script <!--'.repeat(50_000)}`, 'x');

    expect(performance.now() - started).toBeLessThan(5000);
  });
});

describe('a web page with a comment', () => {
  it('has a remark of a person maybe, but not in the condition of Outlook, in a style or in a script', () => {
    for (const page of ['<p>ab</p><!-- Ask Ben -->', '<p>ab</p><!--Ask Ben-->', '<p>ab<!--\nAsk Ben --></p>']) expect(isPageOf(page, 'ab')).toBe(false);
    for (const page of ['<!--[if mso]>x<![endif]--><p>ab</p>', '<style><!-- p{} --></style><p>ab</p>', '<script><!-- a --></script><p>ab</p>'])
      expect(isPageOf(page, 'ab')).toBe(true);
  });
});

describe('a table in UTF-16 that an older version read as UTF-8', () => {
  it('has the letters of the new text, whatever became of its quotes and commas', () => {
    expect(isTableOf(['\0"\0a\0b\0"', 'c\0| d'], 'a, b\n| c\\| d |')).toBe(true);
    for (const line of ['NAx', 'ANx']) expect(isTableOf([line], '\u4E41x')).toBe(true);
  });

  it('has not when a line of it was changed, taken out or added', () => {
    for (const lines of [['ab'], ['ab', 'cx'], ['ab', 'cd', 'Ask Ana'], ['ab', 'cd', 'é']]) expect(isTableOf(lines, 'ab\ncd')).toBe(false);
  });
});
