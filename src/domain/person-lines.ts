import { beforeOldQuote, besideTheNote, inPlainWords, isFlattenedSentence, isOldLossLine, namesOldLoss, withoutOldRefusal } from './library-hints.ts';
import {
  DAMAGED_PDF_NOTE,
  NO_SLIDES_NOTE,
  NO_TEXT_BESIDE_NOTE,
  NO_TEXT_IN_ZIP_NOTE,
  NO_TEXT_NOTE,
  PDF_TEXT_REFUSED_NOTE,
  PICTURE_NOTE,
  PROTECTED_PDF_NOTE,
  SCANNED_PDF_NOTE,
  UNOPENED_ZIP_NOTE,
  VECTOR_NOTE,
} from './kb-document.ts';
import { EMPTY_FILE_NOTE } from './nothing-read.ts';
import { CARRIED_LIST } from './saved-mail.ts';
import { isWithin } from './utilities/is-within.ts';
import { isPageOf, isTableOf } from './wide-reading.ts';

// Whether each line of an old text is one of its file or of this tool, by the new text. `end` is what stands below the last
// line that is, when it can go below the new text as it is.
export type Explained = { readonly isWhole: boolean; readonly end: string };

const SENTENCES: ReadonlySet<string> = new Set([
  DAMAGED_PDF_NOTE,
  EMPTY_FILE_NOTE,
  NO_SLIDES_NOTE,
  NO_TEXT_BESIDE_NOTE,
  NO_TEXT_IN_ZIP_NOTE,
  NO_TEXT_NOTE,
  PDF_TEXT_REFUSED_NOTE,
  PICTURE_NOTE,
  PROTECTED_PDF_NOTE,
  SCANNED_PDF_NOTE,
  UNOPENED_ZIP_NOTE,
  VECTOR_NOTE,
]);

const hasNoWord = (line: string): boolean => /^[|\s\uFFFD-]*$/.test(line);

const isOfTool = (line: string): boolean => SENTENCES.has(line) || isOldLossLine(line);

// The sentences of the library that are in other words now, and in one form whether the file is beside the note or not.
// A list named a file with no note by the file itself.
const inOneForm = (raw: string): string => {
  const line = withoutOldRefusal(raw.trimEnd()).replace(/^(- \[.+\]\(.+)\.md(>?\))$/, '$1$2');
  return namesOldLoss(line) ? line : besideTheNote(inPlainWords(line));
};

const asciiOf = (line: string): string => line.replaceAll(/[^!-~]/g, '');

// A line as the older version gave it. Where it shows the wrong sign, any letters beyond ASCII can stand, and each other
// letter that it still has is in the line.
const isReadingOf = (old: string, now: string): boolean => old === now || (old.includes('\uFFFD') && isWithin(old.replaceAll(/[\s\uFFFD]/g, ''), now));

// Lines that differ in their accents only are few.
const MOST_ALIKE = 100;

const placesOf = (now: ReadonlyArray<string>): ReadonlyMap<string, ReadonlyArray<number>> => {
  const places = new Map<string, number[]>();
  for (const [at, line] of now.entries()) {
    const same = places.get(asciiOf(line)) ?? [];
    same.push(at);
    places.set(asciiOf(line), same);
  }
  return places;
};

// The first place at or after `at` where the new text has the line, told by its ASCII signs first.
const finderIn = (now: ReadonlyArray<string>): ((line: string, at: number) => number | undefined) => {
  const places = placesOf(now);
  const passed = new Map<string, number>();
  return (line, at) => {
    const key = asciiOf(line);
    const same = places.get(key) ?? [];
    let next = passed.get(key) ?? 0;
    while ((same[next] ?? at) < at) next += 1;
    passed.set(key, next);
    return same.slice(next, next + MOST_ALIKE).find((place) => isReadingOf(line, now[place] ?? ''));
  };
};

// The lines of the old text that are a table in UTF-16, or a web page left as it is written, with what the new text has
// besides it: these are compared as a whole.
type Block = { readonly from: number; readonly to: number; readonly now: ReadonlyArray<string> };

const noBlock = (now: ReadonlyArray<string>): Block => ({ from: 0, to: 0, now });

const OPENS = /^\s*(?:\uFFFD\uFFFD)?<[a-z!?]/i;

const CLOSES = /<\/[a-z][^>]*>\s*$/i;

// The words of the page stand in the new text between its head and the list of what a mail carried.
const pageIn = (old: ReadonlyArray<string>, now: ReadonlyArray<string>): Block => {
  const [from, to] = [old.findIndex((line) => OPENS.test(line)), old.findLastIndex((line) => CLOSES.test(line)) + 1];
  if (from < 0 || to <= from) return noBlock(now);
  // In the order of the head: a mail that is quoted in the page can have the same line.
  const start = old.slice(0, from).reduce((at, line) => (hasNoWord(line) ? at : Math.max(at, now.indexOf(line, at) + 1)), 0);
  const list = now.indexOf(CARRIED_LIST);
  const stop = list < start ? now.length : list;
  const words = now.slice(start, stop).filter((line) => !isFlattenedSentence(line));
  return isPageOf(old.slice(from, to).join('\n'), words.join('\n')) ? { from, to, now: [...now.slice(0, start), ...now.slice(stop)] } : noBlock(now);
};

const blockIn = (old: ReadonlyArray<string>, now: ReadonlyArray<string>): Block => {
  const to = old.findLastIndex((line) => line.includes('\0')) + 1;
  if (to === 0) return pageIn(old, now);
  return isTableOf(old.slice(0, to), now.join('\n')) ? { from: 0, to, now: [] } : noBlock(now);
};

const wordsOf = (line: string): ReadonlySet<string> => new Set(line.match(/[\p{L}\p{N}]+/gu));

// Whether a line can be one of the file with words of a person in it: it has all words of that one, or half of the words
// of both. `other` is a line of the new text that the old text does not have.
const isChangeOf = (line: ReadonlySet<string>, other: ReadonlySet<string>): boolean => {
  const shared = [...other].filter((word) => line.has(word)).length;
  return shared > 0 && (shared * 2 >= Math.max(line.size, other.size) || (other.size > 2 && shared === other.size));
};

// Above this, no line goes below the new text.
const MOST_PAIRS = 1_000_000;

const holdsChange = (lines: ReadonlyArray<string>, others: ReadonlyArray<string>): boolean => {
  if (lines.length * others.length > MOST_PAIRS) return true;
  const words = others.map(wordsOf);
  return lines.map(wordsOf).some((line) => words.some((other) => isChangeOf(line, other)));
};

// The lines below the last one that is explained. Not when one of them is of the new text, or can be a changed line of it.
// Nor when it would say there that a part is missing, or put wrong letters or raw HTML into it. `others` are the lines of
// the new text that the old one does not have.
const endOf = (lines: ReadonlyArray<string>, now: ReadonlyArray<string>, others: ReadonlyArray<string>): string => {
  const known = new Set(now);
  const own = lines.filter((line) => !hasNoWord(line));
  const text = lines.join('\n').trim();
  const cannotStay = own.some((line) => known.has(inOneForm(line))) || namesOldLoss(text) || /[\uFFFD\0]|<\/?[a-z!][^>]*>/i.test(text);
  return cannotStay || holdsChange(own, others) ? '' : text;
};

type Matched = { readonly isWhole: boolean; readonly last: number; readonly others: ReadonlyArray<string> };

// `last` is where the last explained line ends.
const matchedIn = (old: ReadonlyArray<string>, now: ReadonlyArray<string>, block: Block): Matched => {
  const find = finderIn(block.now);
  const isCutLine = (line: string): boolean => {
    const before = beforeOldQuote(line);
    return before !== undefined && now.some((one) => one.startsWith(before));
  };
  const met = new Set<number>();
  let at = 0;
  let last = block.to;
  let isWhole = true;
  const lines = [...old.entries()].filter(([index, line]) => !hasNoWord(line) && (index < block.from || index >= block.to));
  for (const [index, line] of lines) {
    const found = find(line, at);
    if (found !== undefined) {
      met.add(found);
      at = found + 1;
    }
    if (found !== undefined || isOfTool(line) || isCutLine(line)) last = Math.max(last, index + 1);
    else isWhole = false;
  }
  return { isWhole, last, others: block.now.filter((line, place) => !hasNoWord(line) && !met.has(place)) };
};

// A line that names a file, without why the file was left out.
const withoutReason = (line: string, reasons: ReadonlyArray<string>): string => {
  const reason = reasons.find((one) => line.endsWith(`, ${one}`) || line.endsWith(`: ${one}`));
  return reason === undefined ? line : line.slice(0, -reason.length - 2);
};

// A line that names a file and says no more of it than its size.
const NAMES_FILE = /^- \[.*\]\((?:<[^>]*>|[^()\s]*)\)(?: \([\d.,]+ \w+\))?$/;

// A line of the new text without the reason, also when it gives another one than the old text for the same file.
const withoutNewReason = (line: string, files: ReadonlyArray<string>): string => files.find((one) => line.startsWith(`${one}, `) || line.startsWith(`${one}: `)) ?? line;

// `reasons` are those that version 0.3.0 gave for a file that it left out.
export const explained = (held: string, next: string, reasons: ReadonlyArray<string> = []): Explained => {
  const raw = held.split('\n');
  const bare = raw.map((line) => withoutReason(line.trimEnd(), reasons));
  const files = bare.filter((line, at) => line !== raw[at]?.trimEnd() || NAMES_FILE.test(line));
  const old = bare.map(inOneForm);
  const now = next.split('\n').map((line) => inOneForm(withoutNewReason(withoutReason(line.trimEnd(), reasons), files)));
  const { isWhole, last, others } = matchedIn(old, now, blockIn(old, now));
  return { isWhole, end: isWhole ? '' : endOf(raw.slice(last), now, others) };
};
