import { describe, expect, it } from 'bun:test';
import { isStampedWith, withBody, withEnd } from './front-matter.ts';

const NOTE = '---\npath: Fwd.eml\nzip_entry: "2026: in/Offsite.eml"\n---\n\nold\n\n---\n\nzip_entry: b.eml\n';

describe('a note whose text is made again', () => {
  it('keeps its stamp as it is, above the new text', () => {
    expect(withBody(NOTE, 'new\n\n')).toBe('---\npath: Fwd.eml\nzip_entry: "2026: in/Offsite.eml"\n---\n\nnew\n');
  });

  it('is not changed when it opens with no whole stamp', () => {
    expect(['old\n', '---\npath: a\n', 'old\n---\npath: a\n---\n'].map((note) => withBody(note, 'new'))).toEqual([undefined, undefined, undefined]);
  });

  it('is known by a field of its stamp, and not by a line of its text', () => {
    expect(isStampedWith(NOTE, ['zip_entry', '2026: in/Offsite.eml'])).toBe(true);
    expect(isStampedWith(NOTE, ['zip_entry', 'Offsite.eml'])).toBe(false);
    expect(isStampedWith(NOTE, ['zip_entry', 'b.eml'])).toBe(false);
  });

  it('gets another end only where it ends with the old words, and nothing is no end', () => {
    expect(withEnd('a\n\nold \n\n', '\nold\n', ' new\n')).toBe('a\n\nnew \n\n');
    expect(withEnd('a\nold\nb', 'old', 'new')).toBeUndefined();
    expect(withEnd('a', ' \n', 'new')).toBeUndefined();
  });
});
