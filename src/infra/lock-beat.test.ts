import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ticks } from './lock-beat.ts';
import { createLockBeat, TICKS } from './lock-beat.ts';

const root = mkdtempSync(join(tmpdir(), 'contoso-beat-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const OLD = new Date('2026-01-01T00:00:00.000Z');
const lockIn = (name: string): string => {
  const path = join(root, name);
  writeFileSync(path, 'one\n');
  utimesSync(path, OLD, OLD);
  return path;
};

// A clock that goes on only when the test says so.
type Hand = { readonly ticks: Ticks; readonly tick: () => void; readonly isRunning: () => boolean };
const handClock = (): Hand => {
  let run: (() => void) | undefined;
  const every: Ticks['every'] = (_, next) => {
    run = next;
    return () => {
      run = undefined;
    };
  };
  return { ticks: { every, sleep: async () => undefined }, tick: () => run?.(), isRunning: () => run !== undefined };
};
// The disk takes its time, so a move can end some ticks later. No limit of its own: the one of the test run ends it.
const tickUntil = async (hand: Hand, isTrue: () => boolean): Promise<void> => {
  while (!isTrue()) {
    hand.tick();
    await Bun.sleep(1);
  }
};

describe('the time of a lock file', () => {
  it('moves while the run works, and no more after the stop', async () => {
    const [path, hand] = [lockIn('moves'), handClock()];
    const beat = createLockBeat(path, undefined, hand.ticks);
    const before = await beat.look();
    const stop = beat.start();
    const isRunning = hand.isRunning();
    hand.tick();
    await stop();

    expect(before).toBe(OLD.getTime());
    expect(await beat.look()).toBeGreaterThan(OLD.getTime());
    expect([isRunning, hand.isRunning()]).toEqual([true, false]);
  });

  it('has the look of the caller in front of each move', async () => {
    const [path, hand] = [lockIn('looks'), handClock()];
    const seen: number[] = [];
    const stop = createLockBeat(path, undefined, hand.ticks).start(async () => {
      seen.push(statSync(path).mtimeMs);
    });
    await tickUntil(hand, () => seen.length > 1);
    await stop();

    expect(seen[0]).toBe(OLD.getTime());
    expect(seen[1]).toBeGreaterThan(OLD.getTime());
  });

  it('starts no move while a slow one still works, and the stop waits for that one', async () => {
    const [path, hand, slow] = [lockIn('slow'), handClock(), Promise.withResolvers<void>()];
    const state = { started: 0, isStopped: false };
    const stop = createLockBeat(path, undefined, hand.ticks).start(async () => {
      state.started += 1;
      await slow.promise;
    });
    for (let ticks = 0; ticks < 3; ticks += 1) hand.tick();
    expect(state.started).toBe(1);

    const stopping = stop().then(() => {
      state.isStopped = true;
    });
    await Bun.sleep(1);
    expect(state.isStopped).toBe(false);

    slow.resolve();
    await stopping;
    expect(statSync(path).mtimeMs).toBeGreaterThan(OLD.getTime());
  });

  it('makes no lock again that is gone, and does not fail for it', async () => {
    const [path, hand] = [lockIn('gone'), handClock()];
    rmSync(path);
    const beat = createLockBeat(path, undefined, hand.ticks);
    const stop = beat.start();
    hand.tick();
    await stop();

    expect(existsSync(path)).toBe(false);
    expect(await beat.look()).toBeUndefined();
  });

  it('does not keep a program alive that forgot to stop it', async () => {
    const script = join(root, 'forgets.ts');
    writeFileSync(
      script,
      `import { createLockBeat } from ${JSON.stringify(join(import.meta.dir, 'lock-beat.ts'))};\ncreateLockBeat(${JSON.stringify(lockIn('forgotten'))}).start();\n`
    );
    const child = Bun.spawn([process.execPath, script], { stdout: 'ignore', stderr: 'ignore', timeout: 20_000 });

    expect(await child.exited).toBe(0);
  }, 30_000);

  it('has the two times of the rule when nobody gives other ones, and no other time', async () => {
    const asked: string[] = [];
    const ticks: Ticks = {
      every: (ms) => {
        asked.push(`move each ${ms}`);
        return () => asked.push('end');
      },
      sleep: async (ms) => {
        asked.push(`look after ${ms}`);
      },
    };
    const beat = createLockBeat(join(root, 'none'), undefined, ticks);
    await beat.start()();
    await beat.pause();

    expect(asked).toEqual(['move each 15000', 'end', 'look after 5000']);
  });
});

describe('the clock of the system', () => {
  // With a sleep that waits for nothing, the looks at a lock are over at once, and a living run loses it.
  it('really sleeps between two looks', () => {
    expect(TICKS.sleep).toBe(Bun.sleep);
  });

  it('calls again and again, and no more after its stop', async () => {
    const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const calls = { first: 0, second: 0 };
    const endFirst = TICKS.every(1, () => {
      calls.first += 1;
      if (calls.first === 2) first.resolve();
    });
    await first.promise;
    endFirst();
    const atStop = calls.first;
    // Another one with the same time counts here, and no clock is read: the first one had as many turns.
    const endSecond = TICKS.every(1, () => {
      calls.second += 1;
      if (calls.second === 10) second.resolve();
    });
    await second.promise;
    endSecond();

    expect(calls.first).toBe(atStop);
  });
});
