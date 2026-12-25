import { isWithin } from './utilities/is-within.ts';

// A file in UTF-16 that was read as UTF-8: each character came as its two halves, and only a half that is an ASCII sign
// can be compared. In the two byte orders the halves come one way round or the other.
type Order = (halves: ReadonlyArray<number>) => ReadonlyArray<number>;

const LOW_FIRST: Order = (halves) => halves;
const HIGH_FIRST: Order = (halves) => halves.toReversed();

const HALF = 256;

const inHalves = (text: string, order: Order): string =>
  [...Array(text.length).keys()].map((at) => String.fromCharCode(...order([text.charCodeAt(at) % HALF, Math.floor(text.charCodeAt(at) / HALF)]))).join('');

const RIGHT_LETTER = /[^\p{ASCII}\uFFFD\s]/u;

// A table lost its quotes and some of its commas in that reading.
const signsOf = (text: string): string => text.replaceAll(/[^!-~]|["|\\,]/g, '');

// Whether the lines of an old table are those of the new text, with no other letter in them.
export const isTableOf = (old: ReadonlyArray<string>, now: string): boolean =>
  !old.some((line) => RIGHT_LETTER.test(line)) && [LOW_FIRST, HIGH_FIRST].some((order) => signsOf(inHalves(now, order)) === signsOf(old.join('')));

const lettersOf = (text: string): string => text.replaceAll(/[^A-Za-z0-9]/g, '');

const without = (text: string, parts: ReadonlyArray<RegExp>): string => parts.reduce((left, part) => left.replaceAll(part, ''), text);

type Unseen = readonly [opens: RegExp, closes: RegExp];

// What no reader sees, from where it opens to where it closes.
const UNSEEN: ReadonlyArray<Unseen> = [
  [/<script\b/i, /<\/script>/i],
  [/<style\b/i, /<\/style>/i],
  [/<title\b/i, /<\/title>/i],
];

const COMMENT: Unseen = [/<!--/, /-->/];

// A comment can be a remark that somebody wrote into the page. Those of Outlook open with a condition.
const REMARK = /<!--(?!\[)\s*[^\s>-]/;

const withoutParts = (page: string, [opens, closes]: Unseen): string => {
  const pieces = page.split(closes);
  return pieces.map((piece, at) => (at < pieces.length - 1 && opens.test(piece) ? piece.slice(0, piece.search(opens)) : piece)).join('');
};

// Without what the new reading adds to the words: the address of a link, a picture, the number of a list.
const wordsOf = (now: string): string => without(now, [/(?<=\])\([^()]*\)/g, /!?\[image: [^[\]]*\]/g, /!\[[^[\]]*\]/g, /^ *\d+\. /gm]);

const AS_IT_IS: Order = ([low = 0, high = 0]) => [low + high * HALF];

// The letters beyond ASCII, which no half of a character is.
const accentsIn = (text: string): string => text.replaceAll(/[^\p{L}\p{N}]|[!-~]/gu, '');

// Whether a web page that an older version left as it is written, tags and all, has the words of its new reading and no
// other. `now` is that reading.
export const isPageOf = (page: string, now: string): boolean => {
  const open = UNSEEN.reduce(withoutParts, page);
  const [seen, words] = [withoutParts(open, COMMENT).replaceAll(/<[^<>]*>|&#?\w+;/g, ''), wordsOf(now)];
  const isWhole = [AS_IT_IS, LOW_FIRST, HIGH_FIRST].some((order) => lettersOf(inHalves(words, order)) === lettersOf(seen));
  return isWhole && !REMARK.test(open) && isWithin(accentsIn(seen), accentsIn(words));
};
