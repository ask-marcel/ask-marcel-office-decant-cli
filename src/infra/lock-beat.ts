// The time of the lock file of a knowledge base. The Bun file API cannot set the time of a file: the boundary carve-out of rule 20,
// as in `files-bun.ts`.
import { stat, utimes } from 'node:fs/promises';
import { LOOK_MS, MOVE_MS } from '../domain/store-lock.ts';
import type { LockBeat } from '../use-cases/ports/lock-file.ts';

type Pace = { readonly moveMs: number; readonly lookMs: number };
const PACE: Pace = { moveMs: MOVE_MS, lookMs: LOOK_MS };

// The clock of the system: `every` gives what stops it.
export type Ticks = { readonly every: (ms: number, run: () => void) => () => void; readonly sleep: (ms: number) => Promise<void> };
const TICKS: Ticks = {
  every: (ms, run) => {
    const timer = setInterval(run, ms);
    // A run that ends in an error does not live on for its sign of life.
    timer.unref();
    return () => clearInterval(timer);
  },
  sleep: async (ms) => Bun.sleep(ms),
};

export const createLockBeat = (path: string, { moveMs, lookMs }: Pace = PACE, ticks: Ticks = TICKS): LockBeat => {
  // It fails when the lock is gone, and makes no file.
  const move = async (): Promise<void> => {
    try {
      const now = new Date();
      await utimes(path, now, now);
    } catch {
      // The next move comes soon, and a run never stops for this.
    }
  };
  return {
    start: (before) => {
      let moving: Promise<void> | undefined;
      const lookAndMove = async (): Promise<void> => {
        await before?.();
        await move();
        moving = undefined;
      };
      // On a slow disk a move can take longer than the time between two of them. The next one waits for its turn.
      const end = ticks.every(moveMs, () => {
        moving ??= lookAndMove();
      });
      return async () => {
        end();
        await moving;
      };
    },
    look: async () => {
      try {
        return (await stat(path)).mtimeMs;
      } catch {
        return undefined;
      }
    },
    pause: async () => ticks.sleep(lookMs),
  };
};
