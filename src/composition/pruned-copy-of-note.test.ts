import { describe, expect, it } from 'bun:test';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { killedAfter } from '../test-helpers/killed-files.ts';
import { SOURCES, WHOLE, archivePrune, copiesOf, holding, pruneAlone, run, worldOf } from '../test-helpers/repair-world.ts';
import type { Source, World } from '../test-helpers/repair-world.ts';
import type { Files } from '../use-cases/ports/files.ts';

type Held = { readonly files: FilesFake; readonly path: string; readonly held: string };

// What one day brings: a clean-up of what is older than so many days, by an update or alone, with the note open in another
// program, or killed between the copy of the note and its write.
type Day = { readonly day: string; readonly prune?: number; readonly how?: 'open' | 'alone' | 'killed' };

type Row = { readonly name: string; readonly days: ReadonlyArray<Day>; readonly copies: ReadonlyArray<string> };

const everyDay = (from: number, to: number, day: Omit<Day, 'day'>): ReadonlyArray<Day> =>
  Array.from({ length: to - from + 1 }, (_, index) => ({ ...day, day: String(from + index) }));

const ROWS: ReadonlyArray<Row> = [
  { name: 'its copy is made in the run that cleans up', days: [{ day: '10', prune: 1 }], copies: ['2026-09-10'] },
  {
    name: 'its copy is of the last day that the clean-up of the run leaves',
    days: [
      { day: '10', how: 'open' },
      { day: '15', prune: 5 },
    ],
    copies: ['2026-09-10'],
  },
  {
    name: 'its copy is one day too old for the clean-up of the run',
    days: [
      { day: '10', how: 'open' },
      { day: '16', prune: 5 },
    ],
    copies: ['2026-09-16'],
  },
  { name: 'a clean-up runs alone the day after', days: [{ day: '10' }, { day: '11', prune: 1, how: 'alone' }], copies: ['2026-09-10'] },
  {
    name: 'a clean-up alone deletes the copy before the note is written',
    days: [
      { day: '10', how: 'open' },
      { day: '20', prune: 5, how: 'alone' },
      { day: '21', prune: 5 },
    ],
    copies: ['2026-09-21'],
  },
  { name: 'the note is open in another program for twelve days', days: [...everyDay(10, 21, { how: 'open' }), { day: '22' }], copies: ['2026-09-10'] },
  {
    name: 'the note is open in another program for twelve days, with a clean-up on each of them',
    days: [...everyDay(10, 21, { how: 'open', prune: 5 }), { day: '22', prune: 5 }],
    copies: ['2026-09-22'],
  },
  {
    name: 'a run is killed between the copy and the write, and the next one cleans up',
    days: [
      { day: '10', how: 'killed' },
      { day: '11', prune: 1 },
    ],
    copies: ['2026-09-10'],
  },
  {
    name: 'a run is killed between the copy and the write, and the next one cleans that copy up',
    days: [
      { day: '10', how: 'killed' },
      { day: '12', prune: 1 },
    ],
    copies: ['2026-09-12'],
  },
];

const isAside = (path: string): boolean => path.includes('/_archive/');

// The disk that lets go of nothing at the place of the note.
const open = ({ files, path }: Held): FilesFake => {
  const refused = async (): ReturnType<Files['writeText']> => ({ ok: false, error: { kind: 'write-failed', path, message: 'open in another program' } });
  return {
    ...files,
    writeText: async (to, text) => (to === path ? refused() : files.writeText(to, text)),
    move: async (from, to) => (from === path ? refused() : files.move(from, to)),
  };
};

// The disk of a run that is killed as soon as it writes over the note that it copied.
const killed = ({ files, path, held }: Held): FilesFake => {
  const { files: dead } = killedAfter(files, 0);
  let isDead = false;
  const alive = (): Files => (isDead ? dead : files);
  return {
    ...files,
    readText: async (from) => alive().readText(from),
    writeText: async (to, text) => {
      isDead ||= to === path && copiesOf(files).includes(held);
      return alive().writeText(to, text);
    },
    move: async (from, to) => alive().move(from, to),
  };
};

const diskOf = (one: Held, how: Day['how']): FilesFake => {
  if (how === 'open') return open(one);
  return how === 'killed' ? killed(one) : one.files;
};

const live = async (one: Held, { day, prune, how }: Day): Promise<void> => {
  const world: World = { ...worldOf(WHOLE), now: `2026-09-${day}T10:00:00Z` };
  if (how === 'alone') return pruneAlone(one.files, prune ?? 1, world);
  await run(diskOf(one, how), prune === undefined ? {} : { prune: archivePrune(prune) }, world).catch(() => undefined);
};

const daysOfCopies = ({ files, path, held }: Held): ReadonlyArray<string> =>
  [...files.written].flatMap(([copy, text]) => (isAside(copy) && copy.endsWith(path.replace('kb/', '/')) && text === held ? [copy.split('/')[2] ?? ''] : []));

const heldBy = async (source: Source): Promise<Held> => holding(source, (note) => note.replace('Yes.', 'Yes, says Ben.'));

describe('the words that somebody wrote into a note, at the end of each run', () => {
  for (const { name, days, copies } of ROWS) {
    for (const source of SOURCES) {
      it(`are in the note or in a copy, and there are never two copies: ${name}: ${source.name}`, async () => {
        const one = await heldBy(source);
        for (const day of days) {
          await live(one, day);
          const isThere = one.files.written.get(one.path) === one.held;
          expect([day.day, isThere || daysOfCopies(one).length > 0, daysOfCopies(one).length < 2]).toEqual([day.day, true, true]);
          if (day.how === 'open' || day.how === 'killed') expect([isThere, daysOfCopies(one).length]).toEqual([true, 1]);
        }

        expect(one.files.written.get(one.path)).toContain(WHOLE);
        expect(daysOfCopies(one)).toEqual([...copies]);
      });
    }
  }

  for (const source of SOURCES) {
    it(`are in the copy also when the run works for three days before its clean-up: ${source.name}`, async () => {
      const one = await heldBy(source);
      const clock = { nowIso: (): string => (one.files.written.get(one.path) === one.held ? '2026-09-10T10:00:00Z' : '2026-09-13T10:00:00Z') };
      await run(one.files, { prune: archivePrune(1) }, { ...worldOf(WHOLE), clock });

      expect(one.files.written.get(one.path)).toContain(WHOLE);
      expect(daysOfCopies(one)).toEqual(['2026-09-10']);
    });
  }

  for (const source of SOURCES) {
    it(`are in a new copy when an old one waits for its delete, which a later run makes: ${source.name}`, async () => {
      const one = await heldBy(source);
      const aside = (day: string): string => one.path.replace('kb/', `kb/_archive/2026-09-${day}/`);
      const on = (day: string): World => ({ ...worldOf(WHOLE), now: `2026-09-${day}T10:00:00Z`, busy: [aside('10')] });
      await run(open(one), {}, on('10'));
      await pruneAlone(one.files, 5, on('20'));
      expect(one.files.written.get(aside('10'))).toBe(one.held);
      await run(one.files, {}, on('21'));
      expect(one.files.written.get(one.path)).toContain(WHOLE);
      await run(one.files, {}, { ...on('22'), busy: [] });

      expect(daysOfCopies(one)).toEqual(['2026-09-21']);
    });
  }
});
