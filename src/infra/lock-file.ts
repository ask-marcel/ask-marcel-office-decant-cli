// The lock of a knowledge base is made with an exclusive create (flag `wx`), which the Bun file API
// does not have: the boundary carve-out of rule 20, as in `files-bun.ts`.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { formatError } from '../domain/utilities/format-error.ts';
import type { FilesError } from '../use-cases/ports/files.ts';
import type { LockFile, ProcessAlive } from '../use-cases/ports/lock-file.ts';

const codeOf = (error: unknown): string => (typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '');

const failed = (path: string, error: unknown): Result<never, FilesError> => err({ kind: 'write-failed', path, message: formatError(error) });

// The folder first, apart: a folder that is a file also answers EEXIST, which is no lock.
const exclusive = async (path: string, text: string): Promise<Result<'created' | 'exists', FilesError>> => {
  try {
    await writeFile(path, text, { flag: 'wx' });
    return ok('created');
  } catch (error) {
    return codeOf(error) === 'EEXIST' ? ok('exists') : failed(path, error);
  }
};

// How long a process may need to write a lock file that it just made.
const WRITTEN_MS = 300;

const textAt = async (path: string): Promise<string | undefined> => {
  try {
    return await Bun.file(path).text();
  } catch {
    return undefined;
  }
};

// A lock ends with a line end. A text with none was cut, or its process is writing it now.
const stillHolds = async (path: string, text: string): Promise<boolean> => {
  if (!text.endsWith('\n')) await Bun.sleep(WRITTEN_MS);
  return (await textAt(path)) === text;
};

const remove = async (path: string): Promise<Result<void, FilesError>> => {
  try {
    await rm(path, { force: true });
    return ok(undefined);
  } catch (error) {
    return failed(path, error);
  }
};

// The right to delete one lock text is a file too, made with an exclusive create: its name comes from
// the text, so nobody can have it for the lock that comes after. A process that was cut off with it
// leaves it. Nobody deletes the one of another process, since two could do so at the same moment: the
// next one makes the file of the next step.
const rightTo = async (path: string, text: string, step = 0): Promise<Result<string, FilesError>> => {
  const right = `${path}.${new Bun.CryptoHasher('sha256').update(text).digest('hex').slice(0, 16)}.${step}`;
  const taken = await exclusive(right, String(process.pid));
  if (!taken.ok) return taken;
  if (taken.value === 'created') return ok(right);
  const owner = Number(await textAt(right));
  const isLeft = Number.isInteger(owner) && !processAlive(owner);
  return isLeft ? rightTo(path, text, step + 1) : failed(path, 'another process takes this lock');
};

const removeOnly = async (path: string, text: string): Promise<Result<void, FilesError>> => {
  const right = await rightTo(path, text);
  if (!right.ok) return right;
  const removed = (await stillHolds(path, text)) ? await remove(path) : failed(path, 'another process has this lock now');
  await remove(right.value);
  return removed;
};

export const createLockFileAt = (path: string): LockFile => ({
  create: async (text) => {
    try {
      await mkdir(dirname(path), { recursive: true });
    } catch (error) {
      return failed(path, error);
    }
    return exclusive(path, text);
  },
  read: async () => {
    const text = await textAt(path);
    return text === undefined ? err({ kind: 'not-found', path, message: `no such file: ${path}` }) : ok(text);
  },
  remove: async (only) => (only === undefined ? remove(path) : removeOnly(path, only)),
});

// Signal 0 asks the system whether the process is there and sends nothing. On Windows, Linux and
// macOS, ESRCH is the one answer for no such process; EPERM is a process of another user.
export const processAlive: ProcessAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return codeOf(error) !== 'ESRCH';
  }
};
