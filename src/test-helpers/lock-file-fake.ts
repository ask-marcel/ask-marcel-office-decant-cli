import { err, ok } from '../domain/result.ts';
import type { FilesError } from '../use-cases/ports/files.ts';
import type { LockFile } from '../use-cases/ports/lock-file.ts';

// One lock file in memory. `text` is what the file holds, undefined when there is none. `takenBy`
// fills the file at the first create that finds none, as another process that takes the lock in the
// same moment does.
export type LockFileFake = LockFile & { text: string | undefined; readonly removals: number[] };

export type LockFileFakeSeed = { readonly text?: string; readonly failCreate?: FilesError; readonly takenBy?: string };

export const createLockFileFake = (seed: LockFileFakeSeed = {}): LockFileFake => {
  let racer = seed.takenBy;
  const fake: LockFileFake = {
    text: seed.text,
    removals: [],
    create: async (text) => {
      if (seed.failCreate !== undefined) return err(seed.failCreate);
      if (racer !== undefined && fake.text === undefined) {
        fake.text = racer;
        racer = undefined;
      }
      if (fake.text !== undefined) return ok('exists');
      fake.text = text;
      return ok('created');
    },
    read: async () => (fake.text === undefined ? err({ kind: 'not-found', path: 'kb/.sync.lock', message: 'no lock' }) : ok(fake.text)),
    remove: async () => {
      fake.removals.push(fake.removals.length + 1);
      fake.text = undefined;
      return ok(undefined);
    },
  };
  return fake;
};
