import { lostMessage } from '../domain/store-lock.ts';
import type { LockFile } from './ports/lock-file.ts';

// Sees when the lock of this run is no longer its own. A computer that sleeps moves no time, so another run takes the lock over
// after some minutes. When this one wakes up, it must write nothing more: its state is older than the one on the disk.
export type LockGuard = {
  // From here on, the lock has this text. `free`: this run lets it go.
  readonly keep: (text: string) => void;
  readonly free: () => void;
  // Goes in front of each move of the time and of each change on the disk. No clock can spare a look: the one of a paused virtual
  // machine says for some seconds that no time went by. A look is one small read, much less than a write.
  readonly look: () => Promise<void>;
};

// `stop` ends the program.
export type LockGuardDeps = { readonly lock: Pick<LockFile, 'read'>; readonly stop: (message: string) => void; readonly kbRoot: string };

export const createLockGuard = ({ lock, stop, kbRoot }: LockGuardDeps): LockGuard => {
  let own: string | undefined;
  const look = async (): Promise<void> => {
    const text = own;
    if (text === undefined) return;
    const read = await lock.read();
    // A short refusal of the disk says nothing about the lock, and the next change looks again.
    if (!read.ok && read.error.kind !== 'not-found') return;
    if (read.ok && read.value === text) return;
    if (own === text) stop(lostMessage(kbRoot));
  };
  return {
    keep: (text) => {
      own = text;
    },
    free: () => {
      own = undefined;
    },
    look,
  };
};
