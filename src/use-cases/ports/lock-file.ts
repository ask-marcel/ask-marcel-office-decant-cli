import type { Result } from '../../domain/result.ts';
import type { ProcessMark } from '../../domain/store-lock.ts';
import type { FilesError } from './files.ts';

// The one lock file of a knowledge base. `create` makes it only when no file is there, in one step,
// so two processes cannot both make it, and makes its folder first: a first run has no folder yet.
export type LockFile = {
  readonly create: (text: string) => Promise<Result<'created' | 'exists', FilesError>>;
  // `not-found` only when the folder is there and the file is not.
  readonly read: () => Promise<Result<string, FilesError>>;
  // With `only`: when the file still holds this text, and for one of the processes that ask at the same
  // moment. The others get an error, and a lock that was made again in the meantime stays.
  // `where`: the place of this process (`ProcessMark`).
  readonly remove: (only?: string, where?: string) => Promise<Result<void, FilesError>>;
};

// The sign of life of a run: the time of its lock file, moved again and again while it works. Another computer or container
// cannot see the process, but it sees this time move. The time itself says nothing, since the clock of a computer can be wrong.
export type LockBeat = {
  // Starts to move the time. The answer stops it. A move that fails does no harm, and none makes the file again.
  // `before`: goes in front of each move.
  readonly start: (before?: () => Promise<void>) => () => Promise<void>;
  // The time now, undefined when it cannot be read.
  readonly look: () => Promise<number | undefined>;
  // Waits until the next look.
  readonly pause: () => Promise<void>;
};

// Whether a process with this id runs now. When the system cannot tell, the answer is yes.
export type ProcessAlive = (pid: number) => boolean;

// Which process it is, as `isOtherProcess` compares it: this one, with no call to another program,
// and the one with an id. Undefined when the system cannot tell.
export type ProcessStart = { readonly own: () => Promise<ProcessMark | undefined>; readonly of: (pid: number) => Promise<ProcessMark | undefined> };
