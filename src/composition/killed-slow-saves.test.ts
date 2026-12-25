import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf, killedAfter } from '../test-helpers/killed-files.ts';
import { PLAN_FOLDERS, planOf030, runPlan } from '../test-helpers/plan-world.ts';
import { FOLDERS, SOURCES, WHOLE, holding, run, worldOf } from '../test-helpers/repair-world.ts';
import { createSlowClock } from '../test-helpers/slow-clock.ts';
import { lostOf, writeIn } from '../test-helpers/story-faults.ts';
import { TWINS, choose, chooseAll, updateSaying, wholeCopy, withFolders } from '../test-helpers/whole-copy-world.ts';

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

// Each kill of the first turn, against the same turns with none. `later` is written between the killed run and the next one.
const killedAt = async (start: FilesFake, copy: (files: FilesFake) => FilesFake, turn: Turn, later = false): Promise<Told> => {
  const words = writeIn(start, 'Ask Ann');
  const whole = copy(start);
  const counting = killedAfter(whole, Infinity);
  await turn({ ...whole, ...counting.files }, '11');
  await turn(whole, '12');
  // An update writes the note of what changed at its source over, killed or not.
  const kept = words.filter((word) => lostOf(whole, [word]).length === 0);
  const right = notesOf(whole);
  const wrong: string[] = [];
  for (let last = 1; last < counting.writes(); last += 1) {
    const files = copy(start);
    await turn({ ...files, ...killedAfter(files, last).files }, '11').catch(() => undefined);
    const own = later ? writeIn(files, 'Ask Ben') : [];
    await turn(files, '12');
    const now = notesOf(files);
    const missing = [...right].filter(([path, text]) => (later ? !now.has(path) : now.get(path) !== text)).map(([path]) => path);
    wrong.push(...[...lostOf(files, [...kept, ...own]), ...missing].map((one) => `after ${last}: ${one}`));
  }
  return { kills: counting.writes(), wrong };
};

const folded = (files: FilesFake): FilesFake => withFolders(copyOf(files));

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
    const { kills, wrong } = await killedAt(files, (disk) => copyOf(disk, FOLDERS), turn, true);

    expect(kills).toBeGreaterThan(3);
    expect(wrong).toStrictEqual([]);
  });

  it('keeps each word in a repair of a plan, also one written after the killed run', async () => {
    const start = await planOf030({ completed: '2026-12-18', names: {} });
    const turn: Turn = async (files, day) => runPlan(files, files, { day: `2${day.slice(1)}`, completed: '2026-12-19', names: { u1: 'Ana Lee' }, saveClock: createSlowClock() });
    const { kills, wrong } = await killedAt(start, (files) => copyOf(files, PLAN_FOLDERS), turn, true);

    expect(kills).toBeGreaterThan(3);
    expect(wrong).toStrictEqual([]);
  });
});
