import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf, killedAfter } from '../test-helpers/killed-files.ts';
import { onceForEachDisk } from '../test-helpers/once-for-each-disk.ts';
import { TWINS, choose, update, updateSaying, withFolders } from '../test-helpers/whole-copy-world.ts';
import type { Said, Twin } from '../test-helpers/whole-copy-world.ts';
import type { Files } from '../use-cases/ports/files.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, exitCodeOf } from './exit-code.ts';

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

// A disk that refuses one read or write in a folder or in the archive, by its number.
type Refused = { readonly files: FilesFake; readonly asked: () => number };
const LOCKED = 'EBUSY: locked';

const refusingOne = (disk: FilesFake, folder: string, place: number): Refused => {
  let asked = 0;
  const isRefused = (path: string): boolean => {
    if (!path.startsWith(`${folder}/`) && !path.startsWith('kb/_archive/')) return false;
    asked += 1;
    return asked === place;
  };
  const files: FilesFake = {
    ...disk,
    readText: async (path) => (isRefused(path) ? err({ kind: 'read-failed', path, message: LOCKED }) : disk.readText(path)),
    writeText: async (path, text) => (isRefused(path) ? err({ kind: 'write-failed', path, message: LOCKED }) : disk.writeText(path, text)),
    writeBytes: async (path, bytes) => (isRefused(path) ? err({ kind: 'write-failed', path, message: LOCKED }) : disk.writeBytes(path, bytes)),
  };
  return { files, asked: () => asked };
};

// One refusal of the disk between the day of the damage and the day of the new name, at each place in turn: a read or a write
// of a note, a copy into the archive, or a save of the record.
describe('a source with a damaged record, a new name and one refusal of the disk', () => {
  type Step = (files: FilesFake, twin: Twin, day: string) => Promise<unknown>;
  const byNewName: Step = async (files, { first }, day) => choose(files, first, day, RENAMED);
  const renamed: Step = async (files, _, day) => updateSaying(files, RENAMED, day);
  const asBefore: Step = async (files, _, day) => updateSaying(files, {}, day);

  // The steps before the refused one, and the ones after it.
  const ORDERS: ReadonlyArray<readonly [string, ReadonlyArray<Step>, Step, ReadonlyArray<Step>]> = [
    ['in the update before it is chosen', [], asBefore, [byNewName, renamed, renamed]],
    ['when it is chosen', [], byNewName, [renamed, renamed]],
    ['in the update after it is chosen', [byNewName], renamed, [renamed, renamed]],
    ['in the update after it is chosen, with the old name back', [byNewName], asBefore, [asBefore, asBefore]],
  ];

  for (const twin of TWINS) {
    for (const [when, before, refused, after] of ORDERS) {
      it(`keeps the words of a person ${when}: ${twin.kind}`, async () => {
        const { disk: start, notes } = await damaged(twin);
        const dayOf = (step: number): string => `2026-09-${12 + step}T10:00:00Z`;
        for (const [at, step] of before.entries()) await step(start, twin, dayOf(at));
        const isKeptAfter = onceForEachDisk(async (disk) => {
          for (const [at, step] of after.entries()) await step(disk, twin, dayOf(before.length + 1 + at));
          return kept(disk, notes).length === notes.length;
        });
        // The story with the refusal at this place, or with none.
        const play = async (place: number): Promise<{ readonly isKept: boolean; readonly asked: number }> => {
          const disk = withFolders(copyOf(start));
          const refusing = refusingOne(disk, twin.folder, place);
          await refused(refusing.files, twin, dayOf(before.length));
          return { isKept: await isKeptAfter(disk), asked: refusing.asked() };
        };
        const { isKept, asked } = await play(0);
        expect([isKept, asked > 0]).toEqual([true, true]);
        const lost: number[] = [];
        for (let place = 1; place <= asked; place += 1) if (!(await play(place)).isKept) lost.push(place);
        expect(lost).toStrictEqual([]);
      }, 60_000);
    }
  }
});

describe('a source of which nothing says any more what it was, and that has a new name', () => {
  // The lists of a site have no new name in this invented Microsoft 365, so their folder is found and read again.
  for (const { kind, folder, first } of TWINS.filter((twin) => twin.kind !== 'lists')) {
    it(`is named in each update, with a way out that works: ${kind}`, async () => {
      const disk = withFolders(createFilesFake());
      await choose(disk, first);
      for (const file of ['.sync-state.json', '.sync-cursor.json']) disk.written.set(`${folder}/${file}`, '');
      const [chosen, next, after] = DAYS;
      await choose(disk, first, chosen, RENAMED);
      const named = await updateSaying(disk, RENAMED, next);
      const name = folder.split('/').at(-1) ?? '';
      expect(exitCodeOf(named.outcome)).toBe(EXIT_DONE_WITH_FAILURES);
      expect(named.shown).toContain(`If ${name} has another name in Microsoft 365 now, choose it under that name, and move the folder ${folder} out of your copy.`);

      for (const path of [...disk.written.keys()]) if (path.startsWith(`${folder}/`)) disk.written.delete(path);
      for (const path of [...disk.binary.keys()]) if (path.startsWith(`${folder}/`)) disk.binary.delete(path);
      expect(exitCodeOf((await updateSaying(disk, RENAMED, after)).outcome)).toBe(EXIT_DONE);
      expect([...disk.written.keys()].filter((path) => path.startsWith(`${folder}/`))).toStrictEqual([]);
    });
  }
});

describe('a plan that is chosen under its new name and gets its old name back', () => {
  const chosenAgain = async (): Promise<{ readonly start: FilesFake; readonly pages: ReadonlyArray<string> }> => {
    const [plan] = TWINS.filter(({ kind }) => kind === 'plan');
    if (plan === undefined) throw new Error('no plan');
    const start = withFolders(createFilesFake());
    await choose(start, plan.first);
    await update(start);
    const pages = [...start.written.keys()].filter((path) => path.startsWith('kb/Planner/Move/') && path.endsWith('.md') && !path.endsWith('/_sync-report.md'));
    for (const path of pages) start.written.set(path, `${(start.written.get(path) ?? '').trimEnd()}\n\n${WORDS}\n`);
    await choose(start, plan.first, DAYS[0], RENAMED);
    return { start, pages };
  };

  it('keeps the words of a person in the cards and the board of its first folder in each update after it', async () => {
    const { start, pages } = await chosenAgain();
    expect(pages).toEqual(['kb/Planner/Move/To do/Book.md', 'kb/Planner/Move/_board.md']);
    for (const day of DAYS.slice(1)) {
      await updateSaying(start, {}, day);
      expect({ day, kept: kept(start, pages) }).toEqual({ day, kept: pages });
    }
  });

  it('keeps them when the first of these updates is killed after any write, or the disk refuses one thing', async () => {
    const { start, pages } = await chosenAgain();
    const [, moved = '', next = '', last = ''] = DAYS;
    const isKeptAfter = onceForEachDisk(async (disk) => {
      await updateSaying(disk, {}, next);
      await updateSaying(disk, {}, last);
      return kept(disk, pages).length === pages.length;
    });
    const play = async (over: (disk: FilesFake) => Files): Promise<boolean> => {
      const disk = withFolders(copyOf(start));
      await updateSaying(over(disk), {}, moved).catch(() => undefined);
      return isKeptAfter(disk);
    };
    const counted = refusingOne(withFolders(copyOf(start)), 'kb/Planner', 0);
    await updateSaying(counted.files, {}, moved);
    const writes = killedAfter(withFolders(copyOf(start)), 1000);
    await updateSaying(writes.files, {}, moved);

    const lost: string[] = [];
    for (let place = 1; place <= counted.asked(); place += 1) if (!(await play((disk) => refusingOne(disk, 'kb/Planner', place).files))) lost.push(`refusal ${place}`);
    for (let most = 1; most <= writes.writes(); most += 1) if (!(await play((disk) => killedAfter(disk, most).files))) lost.push(`kill ${most}`);
    expect([counted.asked() > 10, writes.writes() > 5]).toEqual([true, true]);
    expect(lost).toStrictEqual([]);
  }, 60_000);
});
