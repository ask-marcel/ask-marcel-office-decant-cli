import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../src/test-helpers/files-fake.ts';
import type { FilesFake } from '../src/test-helpers/files-fake.ts';
import { PLAN_FOLDERS, planOf030, runPlan } from '../src/test-helpers/plan-world.ts';
import { FAULTS, copyOf, lostOf, writeIn } from '../src/test-helpers/story-faults.ts';
import type { Files } from '../src/use-cases/ports/files.ts';

// The same stories as in `repair-stories.test.ts`, for the cards and the board of a plan.
const RIGHT = '2026-12-19';
const NAMES = { u1: 'Ana Lee' };
const STARTS = [
  { name: 'a wrong day', old: { completed: '2026-12-18', names: NAMES } },
  { name: 'a wrong day, and a person shown by an id', old: { completed: '2026-12-18', names: {} } },
  { name: 'a person shown by an id', old: { completed: RIGHT, names: {} } },
];
const BOARD = 'kb/Planner/Offsite/_board.md';

const update = async (files: FilesFake, day: string, disk: Files = files): Promise<void> => runPlan(files, disk, { day, completed: RIGHT, names: NAMES });

// The words on the board too, which is no note of its own in the other table.
const writtenIn = (files: FilesFake, word: string): ReadonlyArray<string> => {
  files.written.set(BOARD, `${files.written.get(BOARD) ?? ''}\n${word} on the board.\n`);
  return [...writeIn(files, word), `${word} on the board.`];
};

describe.each(STARTS)('the notes of a plan that version 0.3.0 left with $name', ({ old }) => {
  it('have no copy when nobody wrote in them, and are right after one update', async () => {
    const files = await planOf030(old);
    await update(files, '21');
    await update(files, '22');

    expect([...files.written.keys()].filter((path) => path.includes('/_archive/'))).toStrictEqual([]);
    for (const path of [BOARD, 'kb/Planner/Offsite/To do/Venue.md'])
      expect([files.written.get(path)?.includes(RIGHT), files.written.get(path)?.includes('Ana Lee')]).toEqual([true, true]);
  });

  it.each([...FAULTS])(
    'keep each word that somebody wrote, when $name',
    async ({ on }) => {
      const first = await planOf030(old);
      const words = writtenIn(first, 'Ask Ann');
      const saved = { ...first, written: new Map(first.written) };
      const probe = on(first, Infinity);
      await update(first, '21', probe.files);
      const lost: string[] = [];
      for (let at = 1; at <= probe.count(); at += 1) {
        const files = createFilesFake(PLAN_FOLDERS);
        copyOf(files, saved);
        await update(files, '21', on(files, at).files).catch(() => undefined);
        lost.push(...lostOf(files, words).map((word) => `call ${at}, on that day: ${word}`));
        for (const day of ['22', '23']) await update(files, day);
        lost.push(...lostOf(files, words).map((word) => `call ${at}: ${word}`));
      }

      expect(words).toHaveLength(3);
      expect(probe.count()).toBeGreaterThan(2);
      expect(lost).toStrictEqual([]);
    },
    60_000
  );
});
