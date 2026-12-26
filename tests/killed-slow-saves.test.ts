import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../src/test-helpers/files-fake.ts';
import type { FilesFake } from '../src/test-helpers/files-fake.ts';
import { copyOf, killedAfter } from '../src/test-helpers/killed-files.ts';
import { PLAN_FOLDERS, planOf030, runPlan } from '../src/test-helpers/plan-world.ts';
import { FOLDERS, SOURCES, WHOLE, holding, run, worldOf } from '../src/test-helpers/repair-world.ts';
import { createSlowClock } from '../src/test-helpers/slow-clock.ts';
import { lostOf, writeIn } from '../src/test-helpers/story-faults.ts';
import { TWINS, choose, chooseAll, updateSaying, wholeCopy, withFolders } from '../src/test-helpers/whole-copy-world.ts';

// On a slow disk a save of a record waits, so a run that is killed leaves more notes than its records name. The next run
// brings what is missing, and what a person wrote before the killed run is still there.
type Turn = (files: FilesFake, day: string) => Promise<unknown>;

type Told = { readonly kills: number; readonly wrong: ReadonlyArray<string> };

const notesOf = (files: FilesFake): ReadonlyMap<string, string> =>
  new Map(
    [...files.written]
      .filter(([path]) => path.endsWith('.md') && !path.includes('/_archive/') && !path.endsWith('/_sync-report.md'))
      .map(([path, text]) => [path, text.replace(/^synced.*$/gm, '')])
  );

// Each kill of the first turn, against the same turns with none. In each story somebody writes into every note after the
// killed run, or nobody does, and the next run is on the same day or on the next one.
const STORIES = [false, true].flatMap((later) => ['11', '12'].map((next) => ({ later, next })));

const killedAt = async (start: FilesFake, copy: (files: FilesFake) => FilesFake, turn: Turn): Promise<Told> => {
  const words = writeIn(start, 'Ask Ann');
  const whole = copy(start);
  const counting = killedAfter(whole, Infinity);
  await turn({ ...whole, ...counting.files }, '11');
  await turn(whole, '12');
  // An update writes the note of what changed at its source over, killed or not.
  const kept = words.filter((word) => lostOf(whole, [word]).length === 0);
  const isWrittenOver = ([, text]: readonly [string, string]): boolean => words.some((word) => !kept.includes(word) && text.includes(word));
  const over = new Set([...notesOf(start)].filter(isWrittenOver).map(([path]) => path));
  const right = notesOf(whole);
  const wrong: string[] = [];
  for (let last = 1; last < counting.writes(); last += 1) {
    const killed = copy(start);
    await turn({ ...killed, ...killedAfter(killed, last).files }, '11').catch(() => undefined);
    for (const { later, next } of STORIES) {
      const files = copy(killed);
      if (later) writeIn(files, 'Ask Ben');
      const own = [...notesOf(files)].flatMap(([path, text]) => (over.has(path) ? [] : (text.match(/Ask Ben \d+\./g) ?? [])));
      await turn(files, next);
      const now = notesOf(files);
      const missing = [...right].filter(([path, text]) => (later ? !now.has(path) : now.get(path) !== text)).map(([path]) => path);
      const copied =
        later || words.length > 0
          ? []
          : [...files.written.keys()].filter(
              (path) => path.includes('/_archive/') && path.endsWith('.md') && !/^kb\/_archive\/[^/]+\/_sync-report\.md$/.test(path) && !whole.written.has(path)
            );
      wrong.push(...[...lostOf(files, [...kept, ...own]), ...missing, ...copied].map((one) => `after ${last}, next run on ${next}: ${one}`));
    }
  }
  return { kills: counting.writes(), wrong };
};

const folded = (files: FilesFake): FilesFake => withFolders(copyOf(files));

it('three days of changes in each source copy no note for the words of a person, since a record names each one', async () => {
  const files = await wholeCopy();
  for (const { second } of TWINS) await choose(files, second, '2026-09-10T11:00:00Z');
  for (const day of ['11', '12', '13']) {
    const { shown } = await updateSaying(files, { edited: `2026-09-${day}T08:00:00Z` }, `2026-09-${day}T10:00:00Z`);
    expect(shown).not.toContain('had written');
    expect((await chooseAll(files, `2026-09-${day}T12:00:00Z`)).shown).not.toContain('had written');
  }
});

describe('a run on a slow disk that is killed after any of its writes, with one run after it', () => {
  it('has every source whole when it was the first run of a copy', async () => {
    const { kills, wrong } = await killedAt(withFolders(createFilesFake()), folded, async (files) => chooseAll(files, undefined, { saveClock: createSlowClock() }));

    expect(kills).toBeGreaterThan(50);
    expect(wrong).toStrictEqual([]);
  }, 60_000);

  it('has what changed in each source, and the words in every other note', async () => {
    const start = await wholeCopy();
    for (const { second } of TWINS) await choose(start, second, '2026-09-10T11:00:00Z');
    const { kills, wrong } = await killedAt(start, folded, async (files) => updateSaying(files, { edited: '2026-09-10T15:00:00Z', saveClock: createSlowClock() }));

    expect(kills).toBeGreaterThan(20);
    expect(wrong).toStrictEqual([]);
  }, 60_000);

  it.each(SOURCES.map((source) => [source.name, source] as const))('keeps each word in a repair, also one written after the killed run: %s', async (_, source) => {
    const { files } = await holding(source, (note) => `${note} `);
    const turn: Turn = async (disk, day) => run(disk, {}, { ...worldOf(WHOLE), now: `2026-09-${day}T10:00:00Z`, saveClock: createSlowClock() });
    const { kills, wrong } = await killedAt(files, (disk) => copyOf(disk, FOLDERS), turn);

    expect(kills).toBeGreaterThan(3);
    expect(wrong).toStrictEqual([]);
  });

  it('keeps each word in a repair of a plan, also one written after the killed run', async () => {
    const start = await planOf030({ completed: '2026-12-18', names: {} });
    const turn: Turn = async (files, day) => runPlan(files, files, { day: `2${day.slice(1)}`, completed: '2026-12-19', names: { u1: 'Ana Lee' }, saveClock: createSlowClock() });
    const { kills, wrong } = await killedAt(start, (files) => copyOf(files, PLAN_FOLDERS), turn);

    expect(kills).toBeGreaterThan(3);
    expect(wrong).toStrictEqual([]);
  });
});
