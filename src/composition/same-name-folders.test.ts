import { describe, expect, it } from 'bun:test';
import { compareText } from '../domain/utilities/compare-text.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf } from '../test-helpers/killed-files.ts';
import { ONE_FOLDER, SUFFIXED, choose, chooseAll, libraryId, update, updateSaying, wholeCopy, withFolders } from '../test-helpers/whole-copy-world.ts';
import type { Ran } from '../test-helpers/whole-copy-world.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, exitCodeOf } from './exit-code.ts';

const MADE = await wholeCopy();
await update(MADE);

const exitOf = ({ outcome }: Ran): number => exitCodeOf(outcome);

const under = (disk: FilesFake, folder: string): Readonly<Record<string, string>> =>
  Object.fromEntries([...disk.written].filter(([path]) => path.startsWith(`${folder}/`)).toSorted(([one], [other]) => compareText(one, other)));

const notesUnder = (disk: FilesFake, folder: string): ReadonlyArray<string> => Object.keys(under(disk, folder)).filter((path) => path.endsWith('.md'));

const besideOf = (disk: FilesFake, folder: string): string => {
  const [found] = [...disk.written.keys()].filter((path) => path.startsWith(`${folder}-`) && path.endsWith('/.sync-state.json'));
  return found?.slice(0, -'/.sync-state.json'.length) ?? 'no second folder';
};

// What is left of the record of the first source: nothing at all, or a piece from before its name.
const LEFT: ReadonlyArray<readonly [string, string]> = [
  ['empty', ''],
  ['cut before its name', '{\n  "version": 1,\n  "sour'],
];

const lost = (disk: FilesFake, folder: string, left: string, hasCursor = false): void => {
  disk.written.set(`${folder}/.sync-state.json`, left);
  if (!hasCursor) disk.written.delete(`${folder}/.sync-cursor.json`);
};

const withoutFrontMatter = (disk: FilesFake, folder: string): void => {
  for (const path of notesUnder(disk, folder)) disk.written.set(path, 'words of a person');
};

for (const { kind, folder, first, second } of SUFFIXED) {
  const both = async (): Promise<FilesFake> => {
    const disk = withFolders(copyOf(MADE));
    await choose(disk, second);
    await update(disk);
    return disk;
  };

  describe(`two of the kind ${kind} with one name`, () => {
    for (const [how, left] of LEFT) {
      it(`goes on with the second one when the record of the first is ${how}, and names the first`, async () => {
        const disk = await both();
        const own = besideOf(disk, folder);
        lost(disk, folder, left);
        const before = under(disk, folder);
        const ran = await updateSaying(disk, { edited: '2026-09-11T08:00:00Z' });

        expect(exitOf(ran)).toBe(EXIT_DONE_WITH_FAILURES);
        expect(ran.shown).toContain(`${folder}/.sync-state.json is damaged and does not say any more what it is the record of.`);
        expect(ran.shown).not.toContain('was interrupted');
        expect(Object.values(under(disk, own)).join('\n')).toContain('2026-09-11T08:00:00Z');
        expect(under(disk, folder)).toEqual({ ...before, [`${folder}/.sync-state.json`]: '' });
        // Where the damaged one is, as long as it is not repaired.
        const next = await update(disk);
        expect(next.shown.includes(`The damaged one is kept in kb/_archive/2026-09-11/${folder.slice('kb/'.length)}/.sync-state.json.`)).toBe(left !== '');
      });
    }

    it('reads the first one again by what is kept beside its record', async () => {
      const disk = await both();
      const [own, before] = [besideOf(disk, folder), notesUnder(disk, folder)];
      lost(disk, folder, '', true);
      expect(exitOf(await update(disk))).toBe(EXIT_DONE);
      expect([notesUnder(disk, folder), besideOf(disk, folder)]).toEqual([before, own]);
    });

    it('gives each its own folder when they are chosen again', async () => {
      const disk = await both();
      const own = besideOf(disk, folder);
      const [ofFirst, ofSecond] = [notesUnder(disk, folder), notesUnder(disk, own)];
      lost(disk, folder, '');
      expect(exitOf(await choose(disk, second))).toBe(EXIT_DONE);
      expect([notesUnder(disk, folder), notesUnder(disk, own)]).toEqual([ofFirst, ofSecond]);

      expect(exitOf(await choose(disk, first))).toBe(EXIT_DONE);
      expect([notesUnder(disk, folder), notesUnder(disk, own)]).toEqual([ofFirst, ofSecond]);
      expect(exitOf(await update(disk))).toBe(EXIT_DONE);
    });

    it('gives the second one a folder of its own also when it is chosen after the record of the first is lost', async () => {
      const disk = withFolders(copyOf(MADE));
      lost(disk, folder, '');
      const before = under(disk, folder);
      expect(exitOf(await choose(disk, second))).toBe(EXIT_DONE);
      expect([under(disk, folder), notesUnder(disk, besideOf(disk, folder)).length > 0]).toEqual([before, true]);
    });

    it('stops one whose folder it cannot tell, and writes nothing', async () => {
      const disk = withFolders(copyOf(MADE));
      lost(disk, folder, '');
      withoutFrontMatter(disk, folder);
      const before = under(disk, folder);
      for (const which of [first, second]) {
        const ran = await choose(disk, which);
        expect(exitOf(ran)).not.toBe(EXIT_DONE);
        expect(JSON.stringify([ran.outcome, ran.shown])).toContain(`${folder}/.sync-state.json is damaged, and nothing says any more whose files are in this folder.`);
      }
      expect([under(disk, folder), besideOf(disk, folder)]).toEqual([before, 'no second folder']);
    });
  });
}

for (const { kind, folder, first, second } of ONE_FOLDER) {
  describe(`two of the kind ${kind} with one name`, () => {
    for (const [how, left] of [['whole', undefined] as const, ...LEFT]) {
      it(`leaves the folder to the first one when its record is ${how}`, async () => {
        const disk = withFolders(copyOf(MADE));
        if (left !== undefined) lost(disk, folder, left);
        const before = under(disk, folder);
        const ran = await choose(disk, second);

        expect(exitOf(ran)).not.toBe(EXIT_DONE);
        expect(JSON.stringify([ran.outcome, ran.shown])).toContain(`${folder} holds the files of another source with the name`);
        expect(under(disk, folder)).toEqual(left === undefined ? before : { ...before, [`${folder}/.sync-state.json`]: '' });

        await choose(disk, first);
        expect(notesUnder(disk, folder)).toEqual(notesUnder(MADE, folder));
        const next = await update(disk);
        expect(next.shown).not.toContain('is damaged');
        // The second one was chosen, so each update says why it is not there.
        expect(next.shown).toContain('holds the files of another source with the name');
      });
    }

    it('stops one whose folder it cannot tell, and writes nothing', async () => {
      const disk = withFolders(copyOf(MADE));
      lost(disk, folder, '');
      withoutFrontMatter(disk, folder);
      const before = under(disk, folder);
      const ran = await choose(disk, first);
      expect(JSON.stringify([ran.outcome, ran.shown])).toContain('nothing says any more whose files are in this folder.');
      expect(under(disk, folder)).toEqual(before);
    });
  });
}

describe('a site whose record was damaged', () => {
  const WORDS = 'Ask Ben first.';
  const [papers] = SUFFIXED;
  const root = papers?.folder ?? '';

  it('keeps the words of a person in a library that a run did not read', async () => {
    const disk = withFolders(copyOf(MADE));
    const state = `${root}/.sync-state.json`;
    disk.written.set(state, (disk.written.get(state) ?? '').slice(0, -40));
    const notes = [`${root}/Documents/Plan.pdf.md`, `${root}/Specs/_Draft.pdf.md`];
    for (const note of notes) disk.written.set(note, `${(disk.written.get(note) ?? '').trimEnd()} ${WORDS}\n`);

    await choose(disk, { ...papers?.first, driveIds: [libraryId('Specs')] });
    expect(JSON.parse(disk.written.get('kb/.reread-sources.json') ?? '')).not.toStrictEqual([]);
    expect(exitOf(await update(disk))).toBe(EXIT_DONE);

    const copies = [...disk.written].filter(([path, text]) => path.startsWith('kb/_archive/') && text.includes(WORDS)).map(([path]) => path);
    expect(copies.toSorted(compareText)).toEqual(notes.map((note) => note.replace('kb/', 'kb/_archive/2026-09-11/')));
    expect(JSON.parse(disk.written.get('kb/.reread-sources.json') ?? '')).toStrictEqual([]);
  });

  it('is found again when every source is chosen', async () => {
    const disk = withFolders(copyOf(MADE));
    lost(disk, root, '');
    expect(exitOf(await chooseAll(disk))).toBe(EXIT_DONE);
    expect(notesUnder(disk, root)).toEqual(notesUnder(MADE, root));
  });
});
