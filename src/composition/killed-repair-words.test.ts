import { describe, expect, it } from 'bun:test';
import { copyOf, killedAfter } from '../test-helpers/killed-files.ts';
import { FOLDERS, SOURCES, WHOLE, copiesOf, holding, run, worldOf } from '../test-helpers/repair-world.ts';

const NEXT_DAY = '2026-09-11T10:00:00Z';

describe('a repair that is killed after any of its writes, with one run after it', () => {
  for (const source of SOURCES) {
    it(`keeps the note in which somebody had written: ${source.name}`, async () => {
      const { files: start, held } = await holding(source, (note) => `${note}\nAsk Ben\n`);
      const whole = copyOf(start, FOLDERS);
      const counting = killedAfter(whole, Infinity);
      await run({ ...whole, ...counting.files }, {}, worldOf(WHOLE));

      expect(counting.writes()).toBeGreaterThan(3);
      const lost: number[] = [];
      for (let last = 1; last < counting.writes(); last += 1) {
        const files = copyOf(start, FOLDERS);
        await run({ ...files, ...killedAfter(files, last).files }, {}, worldOf(WHOLE)).catch(() => undefined);
        await run(files, {}, { ...worldOf(WHOLE), now: NEXT_DAY });
        if (!copiesOf(files).includes(held)) lost.push(last);
      }
      expect(lost).toStrictEqual([]);
    });
  }
});
