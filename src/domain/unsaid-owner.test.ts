import { describe, expect, it } from 'bun:test';
import { isNoteOf } from './folder-owner.ts';

const SITE = 'contoso.sharepoint.com,11111111-2222-3333-4444-555555555555,66666666-7777-8888-9999-aaaaaaaaaaaa';

// The folder of a source is given to nobody else on the word of such a note, and it is not taken for the one of another.
describe('a note that does not say of which source it is', () => {
  it('is one with the words of an id in its text, and with no head', () => {
    expect(isNoteOf({ kind: 'team', id: 't' }, 'Copied from the wiki\nteam_id: t\n---\n')).toBeUndefined();
  });

  it('is a file of a library whose id is cut off', () => {
    const cut = `b!${Buffer.alloc(16, 1).toString('base64url')}`;

    expect(isNoteOf({ kind: 'site', id: SITE }, `---\ndrive_id: ${cut}\n---\n`)).toBeUndefined();
  });

  it('is one of a group whose source only speaks of a conversation', () => {
    expect(isNoteOf({ kind: 'group', id: 'g1' }, '---\nsource: conversation g1|c1\n---\n')).toBe(true);
    expect(isNoteOf({ kind: 'group', id: 'g1' }, '---\nsource: copy of conversation g1|c1\n---\n')).toBeUndefined();
  });
});
