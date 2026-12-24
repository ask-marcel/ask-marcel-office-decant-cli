import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { SOURCES } from '../test-helpers/thread-sources.ts';
import type { Ran } from '../test-helpers/thread-sources.ts';

const picture = (id: string, size = 10): NonNullable<MailReaderSeed['attachments']>[string][number] => ({
  id,
  name: 'image001.png',
  contentType: 'image/png',
  size,
  isInline: true,
});

const TWO: MailReaderSeed = { attachments: { m1: [picture('p1'), picture('p2')] } };

const cardsOn = (files: FilesFake): ReadonlyArray<string> =>
  [...files.written.keys()].filter((path) => /^kb\/(?!_archive).*\/_attachments\//.test(path)).map((path) => path.split('/').at(-1) ?? '');
const shownOn = (files: FilesFake): number => [...files.binary.keys()].filter((path) => path.includes('/_inline/')).length;
const archived = (files: FilesFake): ReadonlyArray<string> => files.moves.map((move) => move.from.split('/').at(-1) ?? '');

describe('a picture inside a message that does not come', () => {
  for (const source of SOURCES) {
    // One run on each day, as an old loss and a new one are both asked for.
    const runOn = async (files: FilesFake, day: number, seed: MailReaderSeed, busyFor: ReadonlyArray<string> = []): Promise<Ran> =>
      source.run(files, { now: `2026-09-${String(10 + day)}T10:00:00Z`, refused: seed, busyFor, first: day === 0 });

    it(`${source.name}: keeps one card for each of two pictures of one name, and puts nothing aside, however often it is tried`, async () => {
      const files = createFilesFake();
      for (const day of [0, 1, 2, 3, 4]) {
        await runOn(files, day, TWO, ['p1', 'p2']);

        expect(cardsOn(files)).toEqual(['image001.png.md', 'image001-2.png.md']);
      }
      expect(archived(files)).toStrictEqual([]);
    });

    it(`${source.name}: shows the pictures in the text, and holds no card of them, when they come at the third try`, async () => {
      const files = createFilesFake();
      for (const day of [0, 1]) await runOn(files, day, TWO, ['p1', 'p2']);
      const third = await runOn(files, 2, TWO);

      expect(third.run.summary.failed).toBe(0);
      expect([cardsOn(files), shownOn(files)]).toEqual([[], 2]);
      expect(new Set(archived(files))).toEqual(new Set(['image001.png.md', 'image001-2.png.md']));
    });

    it(`${source.name}: keeps the card of the one that does not come when the other one came`, async () => {
      const files = createFilesFake();
      await runOn(files, 0, TWO, ['p1', 'p2']);
      for (const day of [1, 2, 3]) await runOn(files, day, TWO, ['p2']);

      expect([cardsOn(files), shownOn(files)]).toEqual([['image001-2.png.md'], 1]);
      expect(archived(files)).toEqual(['image001.png.md']);
    });

    it(`${source.name}: has a card again when it came and a later write of its mail does not get it`, async () => {
      const files = createFilesFake();
      await runOn(files, 0, TWO, ['p2']);
      expect(cardsOn(files)).toEqual(['image001-2.png.md']);

      await runOn(files, 1, TWO, ['p1', 'p2']);

      expect(cardsOn(files)).toEqual(['image001-2.png.md', 'image001.png.md']);
    });

    it(`${source.name}: keeps its card when it is too large and another one of its mail is asked for again`, async () => {
      const files = createFilesFake();
      for (const day of [0, 1, 2]) await runOn(files, day, { attachments: { m1: [picture('p1', 4096), picture('p2')] } }, ['p2']);

      expect(cardsOn(files)).toEqual(['image001.png.md', 'image001-2.png.md']);
      expect(archived(files)).toStrictEqual([]);
    });
  }
});
