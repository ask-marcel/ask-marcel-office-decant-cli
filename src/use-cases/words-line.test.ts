import { describe, expect, it } from 'bun:test';
import { wordsLine } from './repairs.ts';

const DAY = 'kb/_archive/2026-09-10';
const line = (changed: ReadonlyArray<string>, unknown: ReadonlyArray<string>, told: ReadonlyArray<string> = []): string | undefined =>
  wordsLine('kb', { kept: () => ({ changed, unknown }) }, told);

describe('what a run says of the copies that it made before a write', () => {
  it('counts one note and one file apart, by what is known of each', () => {
    const told = line([`${DAY}/Chats/a.md`, `${DAY}/Chats/Plan.docx`], [`${DAY}/Chats/b.md`, `${DAY}/Chats/Photo.png`]);

    for (const says of [
      '1 note was not as the last run had recorded it, so somebody may have written in it. A copy of it, as it was, is in _archive/2026-09-10/.',
      '1 file that is not a note was not as the last run had recorded it, so somebody may have changed it. A copy of it, as it was, is in _archive/2026-09-10/.',
      '1 note was copied to _archive/2026-09-10/ before a new text took its place, since no record says whether somebody had written there.',
      '1 file that is not a note was copied to _archive/2026-09-10/ before a new version took its place, since no record says whether somebody had changed it.',
    ])
      expect(told?.split(says)).toHaveLength(2);
  });

  it('counts more of them, and leaves out the notes that a repair tells of itself', () => {
    const files = [`${DAY}/Chats/Plan.docx`, `${DAY}/Chats/Photo.png`];
    const told = line([`${DAY}/Chats/a.md`, ...files], files, [`${DAY}/Chats/a.md`]);

    expect(told).toContain('2 files that are not notes were not as the last run had recorded them');
    expect(told).toContain('2 files that are not notes were copied to _archive/2026-09-10/');
    expect(told).not.toMatch(/\d notes? (?:was|were) /);
    expect(line([], [])).toBeUndefined();
  });

  it('says nothing in a run that looks after no words', () => {
    expect(wordsLine('kb', undefined)).toBeUndefined();
  });
});
