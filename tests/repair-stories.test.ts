import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../src/test-helpers/files-fake.ts';
import type { FilesFake } from '../src/test-helpers/files-fake.ts';
import { BUSY, FOLDERS, SOURCES, WHOLE, failing, givenUp, holding, run, waiting, worldOf } from '../src/test-helpers/repair-world.ts';
import type { Source, World } from '../src/test-helpers/repair-world.ts';
import type { Files } from '../src/use-cases/ports/files.ts';

// Stories of a person who wrote in the notes of a copy that a one-time repair works on. After each run each word is in
// a note or in a copy, whatever Microsoft and the disk refuse, and wherever a run is stopped.

const isNote = (path: string): boolean => path.endsWith('.md') && !path.includes('/_archive/') && !(path.split('/').at(-1) ?? '').startsWith('_');

// Another word in each note, so that the loss of one shows.
const writeIn = (files: FilesFake, word: string): ReadonlyArray<string> =>
  [...files.written.keys()].filter(isNote).map((path, at) => {
    const own = `${word} ${at}.`;
    files.written.set(path, `${files.written.get(path) ?? ''}\n${own}\n`);
    return own;
  });

const lostOf = (files: FilesFake, words: ReadonlyArray<string>): ReadonlyArray<string> => {
  const all = [...files.written.values()].join('\n');
  return words.filter((word) => !all.includes(word));
};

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

type Fault = { readonly name: string; readonly on: (files: FilesFake, at: number) => { readonly files: Files; readonly count: () => number } };

const refusal = (
  kind: 'read-failed' | 'write-failed',
  path: string
): { readonly ok: false; readonly error: { readonly kind: typeof kind; readonly path: string; readonly message: string } } => ({
  ok: false,
  error: { kind, path, message: 'the disk refuses' },
});

// One call of the run is refused, or it is the last one before the run is killed.
const FAULTS: ReadonlyArray<Fault> = [
  {
    name: 'one read of a note is refused',
    on: (files, at) => {
      let reads = 0;
      const readText: Files['readText'] = async (path) => {
        if (path.endsWith('.md')) reads += 1;
        return path.endsWith('.md') && reads === at ? refusal('read-failed', path) : files.readText(path);
      };
      return { files: { ...files, readText }, count: () => reads };
    },
  },
  {
    name: 'one write is refused',
    on: (files, at) => {
      let writes = 0;
      const writeText: Files['writeText'] = async (path, text) => {
        writes += 1;
        return writes === at ? refusal('write-failed', path) : files.writeText(path, text);
      };
      return { files: { ...files, writeText }, count: () => writes };
    },
  },
  {
    name: 'the run is killed after one of its writes',
    on: (files, at) => {
      let writes = 0;
      const dead = (): void => {
        if (writes >= at) throw new Error('killed');
      };
      const writeText: Files['writeText'] = async (path, text) => {
        dead();
        writes += 1;
        return files.writeText(path, text);
      };
      const readText: Files['readText'] = async (path) => {
        dead();
        return files.readText(path);
      };
      return { files: { ...files, readText, writeText }, count: () => writes };
    },
  },
];

const copyOf = (files: FilesFake, from: FilesFake): void => {
  files.written.clear();
  for (const [path, text] of from.written) files.written.set(path, text);
};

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
