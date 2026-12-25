import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { TWINS, choose, update, updateSaying, withFolders } from '../test-helpers/whole-copy-world.ts';
import type { Said, Twin } from '../test-helpers/whole-copy-world.ts';

const WORDS = 'Ask Ben about this.';
const RENAMED: Partial<Said> = { called: (name) => `New ${name}` };
const DAYS = ['2026-09-12T10:00:00Z', '2026-09-13T10:00:00Z', '2026-09-14T10:00:00Z', '2026-09-15T10:00:00Z'] as const;

const isNote = (path: string): boolean => path.endsWith('.md') && !/\/_[^/]*\.md$/.test(path);

// The copy of one source in which somebody wrote, with a record that is damaged.
const damaged = async ({ first, folder }: Twin): Promise<{ readonly disk: FilesFake; readonly notes: ReadonlyArray<string> }> => {
  const disk = withFolders(createFilesFake());
  await choose(disk, first);
  await update(disk);
  const notes = [...disk.written.keys()].filter((path) => path.startsWith(`${folder}/`) && isNote(path));
  for (const path of notes) disk.written.set(path, `${(disk.written.get(path) ?? '').trimEnd()} ${WORDS}\n`);
  disk.written.set(`${folder}/.sync-state.json`, '{ damaged');
  return { disk, notes };
};

// Each note by its name, with the words of the person, where it was or in the archive.
const kept = (disk: FilesFake, notes: ReadonlyArray<string>): ReadonlyArray<string> => {
  const texts = [...disk.written, ...[...disk.binary].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)] as const)];
  const isKept = (note: string): boolean =>
    texts.some(([path, text]) => text.includes(WORDS) && (path === note || (path.startsWith('kb/_archive/') && path.endsWith(note.slice(2)))));
  return notes.filter(isKept);
};

describe('a source with a damaged record that has a new name and is chosen again', () => {
  for (const twin of TWINS) {
    for (const [what, said] of [
      ['keeps the new name', RENAMED],
      ['gets its old name back', {}],
    ] as const) {
      it(`keeps the words of a person in the notes of its old folder in each update after it, when it ${what}: ${twin.kind}`, async () => {
        const { disk, notes } = await damaged(twin);
        expect(notes.length).toBeGreaterThan(0);
        const [chosen, ...updates] = DAYS;
        await choose(disk, twin.first, chosen, RENAMED);
        expect(kept(disk, notes)).toEqual([...notes]);
        for (const day of updates) {
          await updateSaying(disk, said, day);
          expect({ day, kept: kept(disk, notes) }).toEqual({ day, kept: [...notes] });
        }
      });
    }

    // A plan leaves its old folder without reading it, so that one waits as long as an old note of it can get written over.
    it(`waits no longer than its old folder is there to be read: ${twin.kind}`, async () => {
      const { disk } = await damaged(twin);
      const [chosen, ...updates] = DAYS;
      await choose(disk, twin.first, chosen, RENAMED);
      for (const day of updates) await updateSaying(disk, twin.kind === 'plan' ? {} : RENAMED, day);
      expect(JSON.parse(disk.written.get('kb/.reread-sources.json') ?? '')).toStrictEqual([]);
    });
  }
});
