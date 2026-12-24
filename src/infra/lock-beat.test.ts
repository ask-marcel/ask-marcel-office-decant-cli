import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ticks } from './lock-beat.ts';
import { createLockBeat } from './lock-beat.ts';

const root = mkdtempSync(join(tmpdir(), 'contoso-beat-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const OLD = new Date('2026-01-01T00:00:00.000Z');
const FAST = { moveMs: 5, lookMs: 1 };
const lockIn = (name: string): string => {
  const path = join(root, name);
  writeFileSync(path, 'one\n');
  utimesSync(path, OLD, OLD);
  return path;
};
const until = async (isTrue: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 400 && !isTrue(); tries += 1) await Bun.sleep(5);
};

describe('the time of a lock file', () => {
  it('moves while the run works, and no more after the stop', async () => {
    const path = lockIn('moves');
    const beat = createLockBeat(path, FAST);
    const before = await beat.look();
    const stop = beat.start();
    await until(() => statSync(path).mtimeMs !== before);
    const [during] = [await beat.look(), await stop()];
    utimesSync(path, OLD, OLD);
    await Bun.sleep(50);

    expect(before).toBe(OLD.getTime());
    expect(during).toBeGreaterThan(OLD.getTime());
    expect(await beat.look()).toBe(OLD.getTime());
  });

  it('has the look of the caller in front of each move', async () => {
    const path = lockIn('looks');
    const seen: number[] = [];
    const stop = createLockBeat(path, FAST).start(async () => {
      seen.push(statSync(path).mtimeMs);
    });
    await until(() => seen.length > 1);
    await stop();

    expect(seen[0]).toBe(OLD.getTime());
    expect(seen[1]).toBeGreaterThan(OLD.getTime());
  });

  it('starts no move while a slow one still works, and the stop waits for that one', async () => {
    const path = lockIn('slow');
    const state = { now: 0, most: 0, ended: 0 };
    const stop = createLockBeat(path, FAST).start(async () => {
      state.now += 1;
      state.most = Math.max(state.most, state.now);
      await Bun.sleep(40);
      state.now -= 1;
      state.ended += 1;
    });
    await until(() => state.ended > 1 && state.now === 1);
    await stop();

    expect([state.most, state.now]).toEqual([1, 0]);
    utimesSync(path, OLD, OLD);
    await Bun.sleep(80);
    expect(statSync(path).mtimeMs).toBe(OLD.getTime());
  });

  it('makes no lock again that is gone, and does not fail for it', async () => {
    const path = lockIn('gone');
    rmSync(path);
    const beat = createLockBeat(path, FAST);
    const stop = beat.start();
    await Bun.sleep(50);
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

  it('a pause waits', async () => {
    const start = performance.now();
    await createLockBeat(join(root, 'none'), { moveMs: 5, lookMs: 30 }).pause();

    expect(performance.now() - start).toBeGreaterThanOrEqual(25);
  });
});
