import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../src/test-helpers/files-fake.ts';
import type { FilesFake } from '../src/test-helpers/files-fake.ts';
import { BUSY, FOLDERS, SOURCES, WHOLE, failing, givenUp, holding, run, waiting, worldOf } from '../src/test-helpers/repair-world.ts';
import type { Source, World } from '../src/test-helpers/repair-world.ts';
import { FAULTS, copyOf, lostOf, writeIn } from '../src/test-helpers/story-faults.ts';

// Stories of a person who wrote in the notes of a copy that a one-time repair works on. After each run each word is in
// a note or in a copy, whatever Microsoft and the disk refuse, and wherever a run is stopped.

type Start = { readonly name: string; readonly make: (source: Source) => Promise<FilesFake> };

const [CUT, WAITING] = ['cut by 0.3.0', 'waiting for the repair'];

const STARTS: ReadonlyArray<Start> = [
  { name: CUT, make: async (source) => (await holding(source, (note) => `${note} `)).files },
  { name: WAITING, make: async (source) => (await waiting(source)).files },
  {
    name: 'given up by 0.3.0',
    make: async (source) => {
      const { files } = await holding(source, (note) => `${note} `);
      files.written.clear();
      await run(files, { ...source.ask, command: 'sync' }, failing(source, BUSY));
      files.written.set(source.state, givenUp(files.written.get(source.state) ?? ''));
      return files;
    },
  },
];

const DAYS = ['11', '12', '13', '14'] as const;
const worldOn = (source: Source, day: string, busy: ReadonlyArray<string>): World => ({
  ...(busy.includes(day) ? failing(source, BUSY) : worldOf(WHOLE)),
  now: `2026-09-${day}T10:00:00Z`,
});

const BUSY_DAYS: ReadonlyArray<ReadonlyArray<string>> = [[], ['11'], ['12'], ['11', '12'], ['11', '13']];

// A chat day puts each older note of it aside, also one that nobody touched.
const needless = (files: FilesFake): ReadonlyArray<string> =>
  [...files.written.keys()].filter((path) => path.includes('/_archive/') && path.endsWith('.md') && !/\/Chats\/[^/]+\/\d{4}-\d{2}-\d{2}\.md$/.test(path));

// The start is of a library too, but not a card that waits for the repair: a library has its own list for that.
const sourcesOf = (start: Start): ReadonlyArray<readonly [string, Source]> =>
  SOURCES.filter(({ ask }) => ask.siteId === undefined || start.name !== WAITING).map((source) => [source.name, source] as const);

for (const start of STARTS) {
  describe(`the notes of a copy ${start.name}`, () => {
    it.each(sourcesOf(start))(
      'keep each word that somebody wrote before the repair and between its tries: %s',
      async (_, source) => {
        const lost: string[] = [];
        for (const [busy, writesAgain] of BUSY_DAYS.flatMap((days) => [[days, false] as const, [days, true] as const])) {
          const files = await start.make(source);
          const words = [...writeIn(files, 'Ask Ann')];
          for (const day of DAYS) {
            await run(files, {}, worldOn(source, day, busy));
            lost.push(...lostOf(files, words).map((word) => `busy on ${busy.join()}, after ${day}: ${word}`));
            if (writesAgain) words.push(...writeIn(files, `Ask Ben ${day}`));
          }
        }
        expect(lost).toStrictEqual([]);
      },
      60_000
    );

    // A card that only a mark tells from one of this version is no card that a version wrote, so it is not in here.
    it.each(start.name === WAITING ? [] : sourcesOf(start))(
      'have no copy when nobody wrote in them: %s',
      async (_, source) => {
        const copied: string[] = [];
        for (const busy of BUSY_DAYS) {
          const files = await start.make(source);
          for (const day of DAYS) await run(files, {}, worldOn(source, day, busy));
          copied.push(...needless(files).map((path) => `busy on ${busy.join()}: ${path}`));
        }
        // Microsoft was busy in the first update: the new note has no line on the file, and nobody can tell where the old one came from.
        expect(copied.filter((one) => start.name !== CUT || !one.startsWith('busy on 11'))).toStrictEqual([]);
        expect(copied).toHaveLength(new Set(copied.map((one) => one.replace(/_archive\/[^/]+/, ''))).size);
      },
      60_000
    );
  });
}

// The other cards of a mail go the same way as the one of `Seats.csv`.
const SAME_WAY = /^(?:Talk\.msg|Old talk|Saved\.eml) of /;

describe.each([...FAULTS])('when $name', ({ on }) => {
  for (const start of STARTS) {
    it.each(sourcesOf(start).filter(([name]) => !SAME_WAY.test(name)))(
      `each word stays, in the notes of a copy ${start.name}: %s`,
      async (_, source) => {
        const lost: string[] = [];
        for (const busy of [[], ['11', '12']]) {
          const first = await start.make(source);
          const words = writeIn(first, 'Ask Ann');
          const saved = { ...first, written: new Map(first.written) };
          const probe = on(first, Infinity);
          await run({ ...first, ...probe.files }, {}, worldOn(source, '11', busy));
          for (let at = 1; at <= probe.count(); at += 1) {
            const files = createFilesFake(FOLDERS);
            copyOf(files, saved);
            await run({ ...files, ...on(files, at).files }, {}, worldOn(source, '11', busy)).catch(() => undefined);
            for (const day of ['12', '13']) await run(files, {}, worldOn(source, day, busy));
            lost.push(...lostOf(files, words).map((word) => `call ${at}, busy on ${busy.join()}: ${word}`));
          }
        }
        expect(lost).toStrictEqual([]);
      },
      60_000
    );
  }
});
