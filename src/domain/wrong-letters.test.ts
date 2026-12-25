import { describe, expect, it } from 'bun:test';
import { isRepaired, lacksPart } from './cut-files.ts';
import type { RetryEntry } from './retry-policy.ts';
import { hasWrongLetters, textsAskedAgain } from './wrong-letters.ts';

const noteOf = (body: string): string => `---\npath: a\n---\n\n${body}\n`;

const OLD = '| Name |\n| --- |\n| Caf\uFFFD noir |';
const NEW = '| Name |\n| --- |\n| Café noir |';

describe('a note that was read in the wrong character set', () => {
  it('is one of a table or a page with replacement characters, or with zeros between its letters', () => {
    for (const file of ['a.csv', 'A.CSV', 'a.htm', 'a.html']) {
      expect([hasWrongLetters(file, noteOf('Caf\uFFFD')), hasWrongLetters(file, noteOf('N\0a')), hasWrongLetters(file, noteOf('Café'))]).toEqual([true, true, false]);
    }
  });

  it('is not one of another kind, nor one with such a sign in its stamp alone', () => {
    expect(hasWrongLetters('a.docx', noteOf('Caf\uFFFD'))).toBe(false);
    expect(hasWrongLetters('a.csv', '---\npath: Caf\uFFFD\n---\n\nCafé\n')).toBe(false);
  });

  it('makes a card one to ask for again, and repaired when the new one has the right letters', () => {
    const card = 'kb/_attachments/Prices.csv.md';
    const held = { before: [], now: [] };

    expect([lacksPart(card, noteOf(OLD), new Set()), lacksPart(card, noteOf(NEW), new Set())]).toEqual([true, false]);
    expect(isRepaired({ card, before: noteOf(OLD), now: noteOf(NEW) }, held)).toBe(true);
    expect(isRepaired({ card, before: noteOf(OLD), now: noteOf('| \uFFFD |') }, held)).toBe(false);
  });
});

describe('a text that version 0.3.0 refused', () => {
  const entry = (name: string, over: Partial<RetryEntry> = {}): RetryEntry => ({
    item: { id: name, name, kind: 'file', size: 1, path: name, lastModified: '', cTag: '', webUrl: '' },
    attempts: 3,
    reason: 'unrenderable: txt is not a convertible Office/text format. For formats Graph can render, upload the file.',
    ...over,
  });

  it('gets one more try after its three runs', () => {
    expect(textsAskedAgain({ a: entry('Notes.txt'), b: entry('Data.XML') })).toEqual({
      a: { ...entry('Notes.txt'), asked: '1970-01-01' },
      b: { ...entry('Data.XML'), asked: '1970-01-01' },
    });
  });

  it('is left as it is while it has tries, when it was refused for another reason, and when it is no text', () => {
    const retry = { a: entry('Notes.txt', { attempts: 2 }), b: entry('Notes.txt', { reason: 'permanent: no access' }), c: entry('Tool.exe'), d: entry('Makefile') };

    expect(textsAskedAgain(retry)).toStrictEqual(retry);
  });
});
