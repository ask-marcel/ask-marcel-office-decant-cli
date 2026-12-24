// The time of the lock file of a knowledge base. The Bun file API cannot set the time of a file: the boundary carve-out of rule 20,
// as in `files-bun.ts`.
import { stat, utimes } from 'node:fs/promises';
import type { LockBeat } from '../use-cases/ports/lock-file.ts';

type Pace = { readonly moveMs: number; readonly lookMs: number };
// `hold-store.ts` counts the looks: 60 of them are 20 moves.
const PACE: Pace = { moveMs: 15_000, lookMs: 5000 };

export const createLockBeat = (path: string, { moveMs, lookMs }: Pace = PACE): LockBeat => {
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
      const timer = setInterval(() => {
        moving ??= lookAndMove();
      }, moveMs);
      // A run that ends in an error does not live on for its sign of life.
      timer.unref();
      return async () => {
        clearInterval(timer);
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
    pause: async () => Bun.sleep(lookMs),
  };
};
