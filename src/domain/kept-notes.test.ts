import { describe, expect, it } from 'bun:test';
import { changedLine, unknownLine } from './mended-notes.ts';

const COPIES = ['kb/_archive/2026-09-10/Mailbox/a.md', 'kb/_archive/2026-09-10/Mailbox/b.md', 'kb/_archive/2026-09-11/Mailbox/c.md'];

describe('what a run says of the notes that an ordinary write copied first', () => {
  it('is nothing without a copy', () => {
    expect([changedLine('kb', []), unknownLine('kb', [])]).toEqual([undefined, undefined]);
  });

  it('is that somebody may have written in them, when their text was not the recorded one', () => {
    expect(changedLine('kb', COPIES.slice(0, 1))).toBe(
      '1 note was not as the last run had recorded it, so somebody may have written in it. A copy of it, as it was, is in _archive/2026-09-10/.'
    );
    expect(changedLine('kb', COPIES)).toBe(
      '3 notes were not as the last run had recorded them, so somebody may have written in them. A copy of each, as it was, is in _archive/2026-09-10/, _archive/2026-09-11/.'
    );
  });

  it('is a number and the folder when no record tells, and that this is normal after an update', () => {
    const why = 'before a new text took its place, since no record says whether somebody had written there. This is normal after the update from an older version.';
    expect(unknownLine('kb', COPIES.slice(0, 1))).toBe(`1 note was copied to _archive/2026-09-10/ ${why}`);
    expect(unknownLine('kb', COPIES.slice(0, 2))).toBe(`2 notes were copied to _archive/2026-09-10/ ${why}`);
  });
});
