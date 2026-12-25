import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createPacedStates, saveStateWith } from './paced-states.ts';
import type { PacedStates } from './paced-states.ts';

const STATE = 'kb/Chats/.sync-state.json';
const NOTE = 'kb/Chats/Offsite/2026-09-01.md';

type Bench = { readonly disk: FilesFake; readonly states: PacedStates; readonly pass: (ms: number) => void; readonly fill: () => void };

// A disk where each write takes `cost`, on a clock that nothing else moves.
const bench = (cost: number, start = 1_000): Bench => {
  let time = start;
  let full = false;
  const disk = createFilesFake();
  const writeText: FilesFake['writeText'] = async (path, content) => {
    time += cost;
    return full ? err({ kind: 'write-failed', path, message: 'disk full' }) : disk.writeText(path, content);
  };
  return {
    disk,
    states: createPacedStates({ ...disk, writeText }, () => time),
    pass: (ms) => {
      time += ms;
    },
    fill: () => {
      full = true;
    },
  };
};

const saves = ({ disk }: Bench): number => disk.writeLog.filter((path) => path === STATE).length;

describe('the saves of a state that takes long to write', () => {
  it('wait ten times as long as one took, and the last one lands when the source ends', async () => {
    const at = bench(100);
    const { states, disk, pass } = at;
    const { done, saved } = await states.during(async () => {
      for (let chat = 1; chat <= 60; chat += 1) {
        pass(50);
        await states.files.writeText(STATE, `after ${chat}`);
      }
      return disk.written.get(STATE);
    });

    expect(done).not.toBe('after 60');
    expect(saves(at)).toBeLessThan(6);
    expect(saves(at)).toBeGreaterThan(2);
    expect(disk.written.get(STATE)).toBe('after 60');
    expect(saved).toEqual(ok(undefined));
  });

  it('come one for one when they cost little, outside a source, and for any other file', async () => {
    const cheap = bench(3);
    await cheap.states.during(async () => {
      for (const text of ['1', '2', '3']) await cheap.states.files.writeText(STATE, text);
      expect(cheap.disk.written.get(STATE)).toBe('3');
    });
    expect(saves(cheap)).toBe(3);

    const dear = bench(5_000);
    for (const text of ['1', '2']) await dear.states.files.writeText(STATE, text);
    expect(saves(dear)).toBe(2);
    await dear.states.during(async () => {
      for (const text of ['1', '2']) await dear.states.files.writeText(NOTE, text);
      expect(dear.disk.written.get(NOTE)).toBe('2');
    });
  });

  it('land again after exactly ten times the cost of the last one', async () => {
    const at = bench(100);
    await at.states.during(async () => {
      await at.states.files.writeText(STATE, '1');
      at.pass(999);
      await at.states.files.writeText(STATE, '2');
      expect(at.disk.written.get(STATE)).toBe('1');
      at.pass(1);
      await at.states.files.writeText(STATE, '3');
      expect(at.disk.written.get(STATE)).toBe('3');
    });
  });

  it('wait from a cost of five milliseconds on, and the first one never waits', async () => {
    for (const [cost, landed] of [
      [4, '2'],
      [5, '1'],
    ] as const) {
      const { states, disk } = bench(cost, 0);
      await states.during(async () => {
        await states.files.writeText(STATE, '1');
        expect(disk.written.get(STATE)).toBe('1');
        await states.files.writeText(STATE, '2');
        expect(disk.written.get(STATE)).toBe(landed);
      });
    }
  });

  it('are paced for the state itself, and not for a file whose name ends like it', async () => {
    const { states, disk } = bench(5_000);
    const other = 'kb/Chats/my.sync-state.json';
    await states.during(async () => {
      for (const text of ['1', '2']) await states.files.writeText(other, text);
      expect(disk.written.get(other)).toBe('2');
    });
  });

  it('go through the pace when the run hands it over, else to the disk at once', async () => {
    const files = createFilesFake();
    const paced: string[] = [];
    await saveStateWith({ files }, STATE, () => 'plain');
    await saveStateWith(
      {
        files,
        saveState: async (_, text) => {
          paced.push(text());
          return ok(undefined);
        },
      },
      STATE,
      () => 'paced'
    );

    expect(files.written.get(STATE)).toBe('plain');
    expect(paced).toEqual(['paced']);
  });

  it('make their text only when they land', async () => {
    const { states, disk } = bench(100);
    const made: number[] = [];
    await states.during(async () => {
      for (const at of [1, 2, 3, 4]) {
        await states.save(STATE, () => {
          made.push(at);
          return `after ${at}`;
        });
      }
    });

    expect(made).toEqual([1, 4]);
    expect(disk.written.get(STATE)).toBe('after 4');
  });

  it('never put an older state over a newer one', async () => {
    const { states, disk, pass } = bench(100);
    await states.during(async () => {
      for (const text of ['1', '2']) await states.files.writeText(STATE, text);
      pass(10_000);
      await states.files.writeText(STATE, '3');
    });

    expect(disk.written.get(STATE)).toBe('3');
  });

  it('are on the disk when the state is read', async () => {
    const { states } = bench(5_000);
    await states.during(async () => {
      for (const text of ['1', '2']) await states.files.writeText(STATE, text);
      expect(await states.files.readText(STATE)).toEqual(ok('2'));
    });
  });

  it('a save that fails is told at once or when the source ends, and a read gives its text', async () => {
    const { states, fill, pass } = bench(5_000);
    const refused = { ok: false, error: { message: 'disk full' } };
    const { saved } = await states.during(async () => {
      await states.files.writeText(STATE, '1');
      await states.files.writeText(STATE, '2');
      fill();
      expect(await states.files.readText(STATE)).toEqual(ok('2'));
      pass(100_000);
      expect(await states.files.writeText(STATE, '3')).toMatchObject(refused);
      await states.files.writeText(STATE, '4');
    });
    expect(saved).toMatchObject(refused);
  });

  it('land when the work of the source throws, and the next source is not paced by it', async () => {
    const at = bench(100);
    const failing = at.states.during(async () => {
      for (const text of ['one', 'two']) await at.states.files.writeText(STATE, text);
      throw new Error('a fault');
    });

    expect(failing).rejects.toThrow('a fault');
    await failing.catch(() => undefined);
    expect(at.disk.written.get(STATE)).toBe('two');
    await at.states.files.writeText(STATE, 'three');
    expect(at.disk.written.get(STATE)).toBe('three');
  });
});

describe('a save that notes depend on', () => {
  type Shaky = { readonly disk: FilesFake; readonly states: PacedStates; readonly tries: ReadonlyArray<string>; readonly turn: (full: boolean) => void };

  // A slow disk that can be full for a while.
  const shaky = (): Shaky => {
    let time = 0;
    let full = false;
    const tries: string[] = [];
    const disk = createFilesFake({ texts: { [STATE]: 'before' } });
    const writeText: FilesFake['writeText'] = async (path, text) => {
      time += 100;
      tries.push(text);
      return full ? err({ kind: 'write-failed', path, message: 'disk full' }) : disk.writeText(path, text);
    };
    return {
      disk,
      tries,
      states: createPacedStates({ ...disk, writeText }, () => time),
      turn: (next) => {
        full = next;
      },
    };
  };
  const refused = { ok: false, error: { message: 'disk full' } };

  it('lands at once while other saves of the state wait, and no older text comes over it', async () => {
    const { states, disk, tries } = shaky();
    await states.during(async () => {
      for (const text of ['1', '2']) await states.files.writeText(STATE, text);
      expect(disk.written.get(STATE)).toBe('1');
      expect(await states.saveNow(STATE, () => 'mark')).toEqual(ok(undefined));
      expect(disk.written.get(STATE)).toBe('mark');
      expect(await states.files.readText(STATE)).toEqual(ok('mark'));
    });
    expect(disk.written.get(STATE)).toBe('mark');
    expect(tries).toEqual(['1', 'mark']);
  });

  it('goes to the disk in each try, and when the disk refuses it, it is told and no read gives it', async () => {
    const { states, tries, turn } = shaky();
    turn(true);
    const { saved } = await states.during(async () => {
      expect(await states.saveNow(STATE, () => 'mark')).toMatchObject(refused);
      expect(await states.saveNow(STATE, () => 'mark')).toMatchObject(refused);
      expect(await states.files.readText(STATE)).toEqual(ok('before'));
    });
    expect(tries).toEqual(['mark', 'mark']);
    expect(saved).toEqual(ok(undefined));
  });

  it('leaves the text that waited before it when the disk refuses it, and that text lands later', async () => {
    const { states, disk, turn } = shaky();
    await states.during(async () => {
      for (const text of ['1', '2']) await states.files.writeText(STATE, text);
      turn(true);
      expect(await states.saveNow(STATE, () => 'mark')).toMatchObject(refused);
      expect(await states.files.readText(STATE)).toEqual(ok('2'));
      turn(false);
    });
    expect(disk.written.get(STATE)).toBe('2');
  });

  it('puts no older text over one that came while the disk still refused it', async () => {
    const { states, disk, turn } = shaky();
    await states.during(async () => {
      for (const text of ['1', '2']) await states.files.writeText(STATE, text);
      turn(true);
      const mark = states.saveNow(STATE, () => 'mark');
      await states.files.writeText(STATE, '3');
      expect(await mark).toMatchObject(refused);
      turn(false);
    });
    expect(disk.written.get(STATE)).toBe('3');
  });
});
