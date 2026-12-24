import type { Result } from '../../domain/result.ts';
import type { FilesError } from './files.ts';

// The one lock file of a knowledge base. `create` makes it only when no file is there, in one step,
// so two processes cannot both make it, and makes its folder first: a first run has no folder yet.
export type LockFile = {
  readonly create: (text: string) => Promise<Result<'created' | 'exists', FilesError>>;
  readonly read: () => Promise<Result<string, FilesError>>;
  // With `only`: when the file still holds this text, and for one of the processes that ask at the same
  // moment. The others get an error, and a lock that was made again in the meantime stays.
  readonly remove: (only?: string) => Promise<Result<void, FilesError>>;
};

// Whether a process with this id runs now. When the system cannot tell, the answer is yes.
export type ProcessAlive = (pid: number) => boolean;

// When a process started, as `isOtherProcess` compares it: this one, with no call to another program,
// and the one with an id. Undefined when the system cannot tell.
export type ProcessStart = { readonly own: () => Promise<string | undefined>; readonly of: (pid: number) => Promise<string | undefined> };
