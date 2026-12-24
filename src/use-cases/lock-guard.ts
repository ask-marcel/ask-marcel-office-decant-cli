import { lostMessage } from '../domain/store-lock.ts';
import type { LockFile } from './ports/lock-file.ts';

// Sees when the lock of this run is no longer its own. A computer that sleeps moves no time, so another run takes the lock over
// after some minutes. When this one wakes up, it must write nothing more: its state is older than the one on the disk.
export type LockGuard = {
  // From here on, the lock has this text. `free`: this run lets it go.
  readonly keep: (text: string) => void;
  readonly free: () => void;
  readonly look: () => Promise<void>;
  // Goes in front of each write. It reads the lock only when the last look is some time ago, by any clock that moved.
  readonly beforeWrite: () => Promise<void>;
};

// `now`: the time of the day, since it goes on while the computer sleeps. `stop` ends the program.
export type LockGuardDeps = { readonly lock: Pick<LockFile, 'read'>; readonly now: () => number; readonly stop: (message: string) => void; readonly kbRoot: string };

// More than the 15 seconds between two moves of the time, and far less than the 5 minutes of a run that looks at it.
const FRESH_MS = 30_000;

export const createLockGuard = ({ lock, now, stop, kbRoot }: LockGuardDeps): LockGuard => {
  let own: string | undefined;
  let seen = 0;
  const look = async (): Promise<void> => {
    const [text, at] = [own, now()];
    if (text === undefined) return;
    const read = await lock.read();
    // A short refusal of the disk says nothing about the lock, and the next write looks again.
    if (!read.ok && read.error.kind !== 'not-found') return;
    if (read.ok && read.value === text) seen = at;
    else if (own === text) stop(lostMessage(kbRoot));
  };
  return {
    keep: (text) => {
      own = text;
      seen = now();
    },
    free: () => {
      own = undefined;
    },
    look,
    beforeWrite: async () => {
      if (Math.abs(now() - seen) > FRESH_MS) await look();
    },
  };
};
