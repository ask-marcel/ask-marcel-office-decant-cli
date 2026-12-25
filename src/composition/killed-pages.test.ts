import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf, killedAfter } from '../test-helpers/killed-files.ts';
import { COPIED, NEXT_DAY, update, wholeCopy, withFolders } from '../test-helpers/whole-copy-world.ts';

// Made whole by one update, so that the only pages that differ are those of a run that was killed.
const MADE = await wholeCopy();
await update(MADE);

// The pages that the tool draws from all the notes of a source, as `_board.md`, and not its log of runs.
const pagesIn = (disk: FilesFake, folder: string): Readonly<Record<string, string>> =>
  Object.fromEntries(
    [...disk.written]
      .filter(([path]) => path.startsWith(`${folder}/`) && /\/_[^/]*\.md$/.test(path) && !path.endsWith('/_sync-report.md'))
      .toSorted(([one], [other]) => one.localeCompare(other))
  );

// A line that the tool did not draw stays in a board as the words of a person. So an old board shows a card by its old name.
const OLD_PAGE = 'an old page\n';
const olderPage = (path: string, text: string): string => (path.endsWith('/_board.md') ? text.replace('[Book](<To do/Book.md>)', '[Old name](<To do/Old name.md>)') : OLD_PAGE);

// One note of the source is owed again: the record says another version of it, and the pages show an old line.
const owing = ({ folder }: (typeof COPIED)[number]): FilesFake => {
  const disk = withFolders(copyOf(MADE));
  const state = `${folder}/.sync-state.json`;
  const older = (disk.written.get(state) ?? '')
    .replaceAll(/"(?:fingerprint|cTag|lastModified|hash)": "[^"]*"/g, (field) => `${field.slice(0, -1)} old"`)
    .replaceAll(/"lastMessageAt": "[^"]*"/g, '"lastMessageAt": "2026-09-01T00:00:00Z"');
  disk.written.set(state, older);
  for (const [path, text] of Object.entries(pagesIn(disk, folder))) disk.written.set(path, olderPage(path, text));
  return disk;
};

describe('the pages of a source', () => {
  for (const source of COPIED) {
    it(`of ${source.name} are those of the last notes, also after a run that was killed at any write`, async () => {
      const whole = owing(source);
      await update(whole);
      const right = pagesIn(whole, source.folder);
      expect(Object.values(right).filter((text) => text === OLD_PAGE || text.includes('Old name'))).toStrictEqual([]);

      let isKilled = true;
      for (let most = 1; most < 200; most += 1) {
        const disk = owing(source);
        isKilled = await update(killedAfter(disk, most).files).then(
          () => false,
          () => true
        );
        await update(disk, NEXT_DAY);
        expect({ most, pages: pagesIn(disk, source.folder) }).toEqual({ most, pages: right });
        if (!isKilled) break;
      }
      expect(isKilled).toBe(false);
    });
  }

  it('of a plan leave one spare copy of the old board at most, when the run was killed before it drew the new one', async () => {
    const [plan] = COPIED.filter(({ name }) => name === 'a plan');
    if (plan === undefined) throw new Error('no plan');
    const old = owing(plan).written.get(`${plan.folder}/_board.md`) ?? '';
    const spare: Array<ReadonlyArray<string>> = [];
    for (let most = 1; most < 8; most += 1) {
      const disk = owing(plan);
      await update(killedAfter(disk, most).files).catch(() => undefined);
      await update(disk, NEXT_DAY);
      spare.push([...disk.written].filter(([path]) => path.startsWith('kb/_archive/') && path.endsWith('/_board.md')).map(([, text]) => text));
    }
    expect(spare.filter((copies) => copies.length > 0).length).toBeGreaterThan(0);
    expect(spare.filter((copies) => copies.length > 1 || copies.some((text) => text !== old))).toStrictEqual([]);
  });

  it('of the people that will not write is written by the next run', async () => {
    const [people] = COPIED.filter(({ name }) => name === 'the people');
    if (people === undefined) throw new Error('no people');
    const disk = owing(people);
    const chart = `${people.folder}/_org-chart.md`;
    const writeText: FilesFake['writeText'] = async (path, text) => (path === chart ? err({ kind: 'write-failed', path, message: 'EBUSY: locked' }) : disk.writeText(path, text));
    await update({ ...disk, writeText });
    expect(disk.written.get(chart)).toBe(OLD_PAGE);

    await update(disk);
    expect(disk.written.get(chart)).toContain('Jane Doe');
    expect(disk.written.get(`${people.folder}/.sync-state.json`)).not.toContain('"chart"');
  });

  it('are not drawn again when nothing changed', async () => {
    const disk = withFolders(copyOf(MADE));
    const pages = ['kb/People/_org-chart.md', 'kb/Planner/Move/_board.md'];
    for (const page of pages) disk.written.set(page, 'changed by hand\n');
    await update(disk);
    expect(pages.map((page) => disk.written.get(page))).toEqual(pages.map(() => 'changed by hand\n'));
  });
});
