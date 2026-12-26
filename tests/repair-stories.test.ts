import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../src/test-helpers/files-fake.ts';
import { changeState } from '../src/test-helpers/change-state.ts';
import type { FilesFake } from '../src/test-helpers/files-fake.ts';
import { BUSY, FOLDERS, SOURCES, WHOLE, failing, givenUp, holding, run, waiting, worldOf } from '../src/test-helpers/repair-world.ts';
import type { Source, World } from '../src/test-helpers/repair-world.ts';
import { FAULTS, copyOf, lostOf, writeIn } from '../src/test-helpers/story-faults.ts';

// Stories of a person who wrote in the notes of a copy that a one-time repair works on. After each run each word is in
// a note or in a copy, whatever Microsoft and the disk refuse, and wherever a run is stopped.

type Start = { readonly name: string; readonly make: (source: Source) => Promise<FilesFake> };

const [CUT, WAITING, GIVEN_UP] = ['cut by 0.3.0', 'waiting for the repair', 'given up by 0.3.0'];

const STARTS: ReadonlyArray<Start> = [
  { name: CUT, make: async (source) => (await holding(source, (note) => `${note} `)).files },
  { name: WAITING, make: async (source) => (await waiting(source)).files },
  {
    name: GIVEN_UP,
    make: async (source) => {
      const { files } = await holding(source, (note) => `${note} `);
      files.written.clear();
      await run(files, { ...source.ask, command: 'sync' }, failing(source, BUSY));
      await changeState(files, source.state, givenUp);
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

    // The record of the texts does not know a note of 0.3.0, so each one that the repair writes over is copied one time.
    // A card that only a mark tells from one of this version is no card that a version wrote, so it is not in here.
    it.each(start.name === WAITING ? [] : sourcesOf(start))(
      `have ${start.name === CUT ? 'one copy' : 'no copy'} when nobody wrote in them: %s`,
      async (_, source) => {
        const copied: string[] = [];
        for (const busy of BUSY_DAYS) {
          const files = await start.make(source);
          const old = new Map(files.written);
          for (const day of DAYS) await run(files, {}, worldOn(source, day, busy));
          const made = needless(files);
          expect(made.map((path) => files.written.get(path))).toEqual(made.map((path) => old.get(path.replace(/_archive\/[^/]+\//, ''))));
          // Microsoft was busy in the first update: the new note has no line on the file, and nobody can tell where the old one came from.
          const hasParent = busy.includes('11') && source.ask.chats !== true && source.ask.siteId === undefined;
          expect(made.map((path) => path.split('/').at(-1)?.toLowerCase())).toEqual(
            start.name === CUT ? [...(hasParent ? ['offsite.md'] : []), `${source.note.toLowerCase()}.md`] : []
          );
          copied.push(...made.map((path) => `busy on ${busy.join()}: ${path}`));
        }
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

// The notes that have the whole text of the file.
const repaired = (files: FilesFake): ReadonlyArray<string> =>
  [...files.written].flatMap(([path, text]) => (path.endsWith('.md') && !path.includes('/_archive/') && text.includes(WHOLE) ? [path] : [])).sort();

// The meeting has a file that cannot be converted there, which no version asks for again.
const madeUp = (start: Start): ReadonlyArray<readonly [string, Source]> => sourcesOf(start).filter(([, { ask }]) => start.name !== GIVEN_UP || ask.calendar !== true);

describe.each([...FAULTS])('a repair that did not get through, since $name', ({ on }) => {
  for (const start of STARTS) {
    it.each(madeUp(start))(
      `is made up by the next runs, in the notes of a copy ${start.name}: %s`,
      async (_, source) => {
        const open: string[] = [];
        for (const word of ['Ask Ann', '']) {
          const first = await start.make(source);
          if (word !== '') writeIn(first, word);
          const saved = { ...first, written: new Map(first.written) };
          const probe = on(first, Infinity);
          await run({ ...first, ...probe.files }, {}, worldOn(source, '11', []));
          for (const day of ['12', '13']) await run(first, {}, worldOn(source, day, []));
          const right = repaired(first);
          expect(right).not.toStrictEqual([]);
          for (let at = 1; at <= probe.count(); at += 1) {
            const files = createFilesFake(FOLDERS);
            copyOf(files, saved);
            await run({ ...files, ...on(files, at).files }, {}, worldOn(source, '11', [])).catch(() => undefined);
            for (const day of ['12', '13']) await run(files, {}, worldOn(source, day, []));
            const now = repaired(files);
            open.push(...right.filter((path) => !now.includes(path)).map((path) => `call ${at}, ${word === '' ? 'untouched' : 'with words'}: ${path}`));
          }
        }
        expect(open).toStrictEqual([]);
      },
      60_000
    );
  }
});
