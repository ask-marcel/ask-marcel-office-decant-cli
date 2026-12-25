import { describe, expect, it } from 'bun:test';
import type { DriveState } from '../domain/site-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { countRepaired, lackingNotes, shownLacking } from './lacking-notes.ts';

const WRONG = 'Caf\uFFFD';

const drive = (files: Readonly<Record<string, ReadonlyArray<string>>>, lacking?: ReadonlyArray<string>): DriveState => ({
  name: 'Documents',
  deltaLink: 'c1',
  pending: [],
  items: Object.fromEntries(Object.entries(files).map(([id, outputs]) => [id, { path: id, cTag: 'c1', outputs, modified: '' }])),
  retry: {},
  folders: {},
  ...(lacking === undefined ? {} : { lacking }),
});

describe('the notes of a library that were read in the wrong character set', () => {
  it('are found among those that have a note, in each kind that has letters of its own', async () => {
    const files = createFilesFake({
      texts: { 'a.csv.md': WRONG, 'b.htm.md': WRONG, 'c.html.md': WRONG, 'd.docx.md': WRONG, 'e.msg.md': '<html><body>Yes</body></html>', 'f.csv.md': 'Café' },
    });
    const known = drive({
      'a.csv': ['a.csv.md'],
      'b.htm': ['b.htm.md'],
      'c.html': ['c.html.md'],
      'd.docx': ['d.docx.md'],
      'e.msg': ['e.msg.md'],
      'f.csv': ['f.csv.md'],
      'g.csv': [],
    });

    expect(await lackingNotes(files, known)).toEqual(['a.csv', 'b.htm', 'c.html', 'e.msg']);
  });

  it('are shown by their note, and one that has none, or is gone, shows nothing', async () => {
    const files = createFilesFake({ texts: { 'a.csv.md': WRONG } });

    expect([...(await shownLacking(files, drive({ 'a.csv': ['a.csv.md'], 'b.csv': [] }, ['a.csv', 'b.csv', 'gone.csv'])))]).toEqual(['a.csv']);
    expect((await shownLacking(files, undefined)).size).toBe(0);
    expect((await shownLacking(files, drive({ 'a.csv': ['a.csv.md'] }))).size).toBe(0);
  });

  it('are counted when their new note is right, and not when there is none', async () => {
    const files = createFilesFake({ texts: { 'a.csv.md': 'Café', 'b.csv.md': WRONG } });
    const shown = new Set(['a.csv', 'b.csv', 'c.csv']);
    const before = drive({ 'a.csv': ['a.csv.md'], 'b.csv': ['b.csv.md'], 'c.csv': ['c.csv.md'] }, ['a.csv', 'b.csv', 'c.csv']);

    expect(await countRepaired(files, shown, before, drive({ 'a.csv': ['a.csv.md'], 'b.csv': ['b.csv.md'] }))).toBe(1);
    expect(await countRepaired(files, shown, before, undefined)).toBe(0);
    expect(await countRepaired(files, shown, undefined, before)).toBe(0);
  });
});
