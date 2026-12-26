import { describe, expect, it } from 'bun:test';
import { noteTextHash, parseNoteTexts, placeOfNote, serializeNoteTexts } from './note-texts.ts';

describe('the place of a note', () => {
  it.each([
    ['_sync-report.md', '', '_sync-report.md'],
    ['Mailbox/threads/t1/a.md', 'Mailbox', 'threads/t1/a.md'],
    ['People/Jane Doe.md', 'People', 'Jane Doe.md'],
    ['Picked/Files/Plan.docx.md', 'Picked', 'Files/Plan.docx.md'],
    ['Group inboxes/Leads/threads/t1/a.md', 'Group inboxes/Leads', 'threads/t1/a.md'],
    ['SharePoint sites/Papers/Documents/a.md', 'SharePoint sites/Papers', 'Documents/a.md'],
    ['Planner/a.md', 'Planner', 'a.md'],
  ])('of %s is in the record of its source', (path, folder, note) => {
    expect(placeOfNote(path)).toEqual({ folder, note });
  });

  it('is the same in both Unicode forms of a name', () => {
    expect(placeOfNote('People/Zoe\u0308.md')).toEqual(placeOfNote('People/Zo\u00EB.md'));
  });
});

describe('the hash of a text', () => {
  it('is the same with the line ends of Windows, and another one for each other text', () => {
    expect(noteTextHash('a\r\nb\r\n')).toBe(noteTextHash('a\nb\n'));
    expect(noteTextHash('a\nb')).not.toBe(noteTextHash('a\nb\n'));
    expect(noteTextHash('a')).toHaveLength(32);
  });
});

describe('the record of the texts', () => {
  it('gives back what was saved, also of a note with a name that JSON knows by itself', () => {
    const texts = new Map([
      ['a "b".md', '1'],
      ['__proto__', '2'],
    ]);

    expect([...parseNoteTexts(serializeNoteTexts(texts))]).toEqual([...texts]);
  });

  it.each(['', '{', 'null', '[]', '"a"', '{}', '{"version":1}', '{"version":1,"texts":null}', '{"version":1,"texts":"a"}', '{"version":2,"texts":{"a.md":"1"}}'])(
    'knows no text when it is damaged or of another version: %s',
    (raw) => {
      expect(parseNoteTexts(raw).size).toBe(0);
    }
  );

  it('leaves out an entry that is no hash', () => {
    expect([...parseNoteTexts('{"version":1,"texts":{"a.md":1,"b.md":"2"}}')]).toEqual([['b.md', '2']]);
  });
});
