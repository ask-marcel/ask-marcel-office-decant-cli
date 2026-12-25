import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import { ASKED_SOURCES } from '../test-helpers/ask-again-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createPacedStates } from './paced-states.ts';
import type { PacedStates } from './paced-states.ts';

const STATE = 'kb/Chats/.sync-state.json';
const OTHER = 'kb/Mailbox/.sync-state.json';

type Bench = { readonly disk: FilesFake; readonly states: PacedStates; readonly tried: ReadonlyArray<string>; readonly pass: (ms: number) => void };

// A disk where each state takes `cost`, on a clock that nothing else moves, and that refuses the saves named.
const bench = (disk: FilesFake, cost: number, refused: (save: number) => boolean): Bench => {
  let time = 0;
  const tried: string[] = [];
  const writeText: FilesFake['writeText'] = async (path, content) => {
    if (!path.endsWith('.sync-state.json')) return disk.writeText(path, content);
    tried.push(content);
    time += cost;
    return refused(tried.length) ? err({ kind: 'write-failed', path, message: 'disk full' }) : disk.writeText(path, content);
  };
  const pass = (ms: number): void => {
    time += ms;
  };
  return { disk, tried, pass, states: createPacedStates({ ...disk, writeText }, () => time) };
};

const REFUSED = { ok: false, error: { kind: 'write-failed', message: 'disk full' } };

// The first save lands and takes long, so the ones after it are held back.
const holdingBack = async ({ states }: Bench, ...texts: ReadonlyArray<string>): Promise<void> => {
  for (const text of ['0', ...texts]) expect(await states.files.writeText(STATE, text)).toEqual(ok(undefined));
};

describe('a held state that the disk refuses', () => {
  it('is tried again at each read, which gives its text and not the older one on the disk', async () => {
    const at = bench(createFilesFake(), 100, (save) => save === 2 || save === 3);
    const { saved } = await at.states.during(async () => {
      await holdingBack(at, '1');
      for (const onDisk of ['0', '0', '1']) {
        expect(await at.states.files.readText(STATE)).toEqual(ok('1'));
        expect(at.disk.written.get(STATE)).toBe(onDisk);
      }
    });

    expect(saved).toEqual(ok(undefined));
    expect(at.tried).toEqual(['0', '1', '1', '1']);
  });

  it('is tried again when the source ends, and is then no failure', async () => {
    const at = bench(createFilesFake(), 100, (save) => save === 2);
    const { saved } = await at.states.during(async () => {
      await holdingBack(at, '1');
      await at.states.files.readText(STATE);
    });

    expect(saved).toEqual(ok(undefined));
    expect(at.disk.written.get(STATE)).toBe('1');
  });

  it('gives way to the next save, and is not put over it', async () => {
    const at = bench(createFilesFake(), 100, (save) => save === 2);
    const { saved } = await at.states.during(async () => {
      await holdingBack(at, '1');
      await at.states.files.readText(STATE);
      at.pass(1_000);
      await at.states.files.writeText(STATE, '2');
      expect(at.disk.written.get(STATE)).toBe('2');
    });

    expect(saved).toEqual(ok(undefined));
    expect(at.disk.written.get(STATE)).toBe('2');
    expect(at.tried).toEqual(['0', '1', '2']);
  });

  it('is not put over a newer one that landed while the disk was still busy with it', async () => {
    const disk = createFilesFake();
    const late = Promise.withResolvers<undefined>();
    let time = 0;
    const writeText: FilesFake['writeText'] = async (path, content) => {
      time += 100;
      if (content !== 'older') return disk.writeText(path, content);
      await late.promise;
      return err({ kind: 'write-failed', path, message: 'disk full' });
    };
    const states = createPacedStates({ ...disk, writeText }, () => time);
    const { saved } = await states.during(async () => {
      for (const text of ['0', 'older']) await states.files.writeText(STATE, text);
      const read = states.files.readText(STATE);
      time += 1_000;
      await states.files.writeText(STATE, 'newer');
      late.resolve(undefined);
      expect(await read).toEqual(ok('newer'));
    });

    expect(saved).toEqual(ok(undefined));
    expect(disk.written.get(STATE)).toBe('newer');
  });

  it('to the end is told by its own source, and the next one neither tells it nor saves it', async () => {
    const at = bench(createFilesFake(), 100, (save) => save === 2 || save === 3);
    const first = await at.states.during(async () => {
      await holdingBack(at, '1');
      await at.states.files.readText(STATE);
    });
    const next = await at.states.during(async () => at.states.files.writeText(OTHER, '2'));

    expect(first.saved).toMatchObject(REFUSED);
    expect(next.saved).toEqual(ok(undefined));
    expect(await at.states.files.readText(STATE)).toEqual(ok('0'));
    expect(at.tried).toEqual(['0', '1', '1', '2']);
  });

  it('after its source ended is no work of the next one', async () => {
    const disk = createFilesFake();
    const late = Promise.withResolvers<undefined>();
    let time = 0;
    const writeText: FilesFake['writeText'] = async (path, content) => {
      time += 100;
      if (content !== 'slow') return disk.writeText(path, content);
      await late.promise;
      return err({ kind: 'write-failed', path, message: 'disk full' });
    };
    const states = createPacedStates({ ...disk, writeText }, () => time);
    let read: Promise<unknown> = Promise.resolve();
    await states.during(async () => {
      for (const text of ['0', 'slow']) await states.files.writeText(STATE, text);
      read = states.files.readText(STATE);
    });
    late.resolve(undefined);
    expect(await read).toEqual(ok('0'));

    expect((await states.during(async () => undefined)).saved).toEqual(ok(undefined));
  });

  it('stays with the source that works on, when another one ends', async () => {
    const at = bench(createFilesFake(), 100, (save) => save === 2);
    const { saved } = await at.states.during(async () => {
      await holdingBack(at, '1');
      expect((await at.states.during(async () => undefined)).saved).toMatchObject(REFUSED);
    });

    expect(saved).toEqual(ok(undefined));
    expect(at.disk.written.get(STATE)).toBe('1');
  });
});

// The sync that is told stops before it draws its overview. Saved after all, its state would say that nothing changed,
// and the next run would leave the overview out.
describe('a state that the disk refuses at once', () => {
  it('is told and not tried again, and a read gives the disk', async () => {
    const at = bench(createFilesFake({ texts: { [STATE]: '0' } }), 100, (save) => save === 1);
    const { saved } = await at.states.during(async () => {
      expect(await at.states.files.writeText(STATE, '1')).toMatchObject(REFUSED);
      expect(await at.states.files.readText(STATE)).toEqual(ok('0'));
    });

    expect(saved).toEqual(ok(undefined));
    expect(at.disk.written.get(STATE)).toBe('0');
    expect(at.tried).toEqual(['1']);
  });
});

const REFUSALS: ReadonlyArray<readonly [string, (save: number) => boolean]> = [
  ['once', (save) => save === 1],
  ['twice', (save) => save <= 2],
  ['always', () => true],
];

// The notes and the states, without what says when a run was. The fields of a state can stand in another order.
const contentOf = (disk: FilesFake): Readonly<Record<string, unknown>> =>
  Object.fromEntries(
    [...disk.written].map(([path, text]) => {
      const undated = text.replaceAll(/^synced_at: .*$/gm, '').replaceAll(/"lastRun": "[^"]*"/g, '"lastRun": ""');
      return [path, path.endsWith('.sync-state.json') ? JSON.parse(undated) : undated];
    })
  );

describe('a source whose state the disk refuses', () => {
  for (const { name, run, landed } of ASKED_SOURCES) {
    it(`gives ${name} in the end, and never says that all is well while the state is not saved`, async () => {
      // The source names the item until a state that is past it is on the disk.
      const turn = async (disk: FilesFake, cost: number, refused: (save: number) => boolean, day: string): Promise<boolean> => {
        const { states } = bench(disk, cost, refused);
        const first = ![...disk.written.keys()].some((path) => path.endsWith('.sync-state.json'));
        const { done, saved } = await states.during(async () => run({ files: { ...disk, ...states.files }, now: `2026-09-${day}T06:00:00Z`, refused: false, first }));
        return done.ok && saved.ok;
      };
      const whole = createFilesFake();
      expect(await turn(whole, 0, () => false, '10')).toBe(true);
      await turn(whole, 0, () => false, '11');

      for (const cost of [0, 100]) {
        for (const [often, refused] of REFUSALS) {
          const disk = createFilesFake();
          const well = await turn(disk, cost, refused, '10');
          const onDisk = [...disk.written.keys()].some((path) => path.endsWith('.sync-state.json'));
          if (well) expect({ often, onDisk }).toEqual({ often, onDisk: true });
          if (often === 'always') expect(well).toBe(false);

          expect(await turn(disk, cost, () => false, '11')).toBe(true);
          expect([...disk.written.keys(), ...disk.binary.keys()].some((path) => path.endsWith(`/${landed}`))).toBe(true);
          expect(contentOf(disk)).toEqual(contentOf(whole));
        }
      }
    });
  }
});
