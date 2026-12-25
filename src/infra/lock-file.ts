// The lock of a knowledge base is made with an exclusive create (flag `wx`), which the Bun file API
// does not have: the boundary carve-out of rule 20, as in `files-bun.ts`.
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { isOwnerGone, ownerText } from '../domain/store-lock.ts';
import { formatError } from '../domain/utilities/format-error.ts';
import type { FilesError } from '../use-cases/ports/files.ts';
import type { LockFile, ProcessAlive } from '../use-cases/ports/lock-file.ts';

const codeOf = (error: unknown): string => (typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '');

const failed = (path: string, error: unknown): Result<never, FilesError> => err({ kind: 'write-failed', path, message: formatError(error) });

const textAt = async (path: string): Promise<string | undefined> => {
  try {
    return await Bun.file(path).text();
  } catch {
    return undefined;
  }
};

type WriteNew = (path: string, text: string) => Promise<void>;
const writeNew: WriteNew = async (path, text) => writeFile(path, text, { flag: 'wx' });

// The folder first, apart: a folder that is a file also answers EEXIST, which is no lock. The text is read
// back: a computer that slept between the create and the write can find that another process took the empty file over.
const exclusive = async (path: string, text: string, write: WriteNew = writeNew): Promise<Result<'created' | 'exists', FilesError>> => {
  try {
    await write(path, text);
    return ok((await textAt(path)) === text ? 'created' : 'exists');
  } catch (error) {
    return codeOf(error) === 'EEXIST' ? ok('exists') : failed(path, error);
  }
};

// A lock ends with a line end. A text with none was cut, or its process is writing it now. After this time,
// nobody writes it any more. A time far in the future comes from a wrong clock, and would hold the store until then.
const WRITTEN_MS = 60_000;

// The time of a lock that nobody writes any more, which tells it from the next one with the same text: each lock that is
// being made has no text at first. None when its process can still write it, or when there is no file.
const leftAt = async (path: string, text: string): Promise<number | undefined> => {
  try {
    const { mtimeMs } = await stat(path);
    return text.endsWith('\n') || Math.abs(Date.now() - mtimeMs) >= WRITTEN_MS ? mtimeMs : undefined;
  } catch {
    return undefined;
  }
};

const remove = async (path: string): Promise<Result<void, FilesError>> => {
  try {
    await rm(path, { force: true });
    return ok(undefined);
  } catch (error) {
    return failed(path, error);
  }
};

const isMissing = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return false;
  } catch (error) {
    return codeOf(error) === 'ENOENT';
  }
};

// A shared folder that cannot be reached for a moment also answers that there is no such file.
const isGone = async (path: string): Promise<boolean> => (await isMissing(path)) && !(await isMissing(dirname(path)));

// The right to delete one lock text is a file too, made with an exclusive create: its name comes from
// the text, so nobody can have it for the lock that comes after. A process that was cut off with it
// leaves it. Nobody deletes the one of another process, since two could do so at the same moment: the
// next one makes the file of the next step. It has the process id and the place of its owner: here,
// nobody can say if a process of another place is gone.
type Asking = { readonly where: string; readonly write?: WriteNew };
const rightTo = async (path: string, text: string, asking: Asking, step = 0): Promise<Result<string, FilesError>> => {
  const right = `${path}.${new Bun.CryptoHasher('sha256').update(text).digest('hex').slice(0, 16)}.${step}`;
  const taken = await exclusive(right, ownerText(process.pid, asking.where), asking.write);
  if (!taken.ok) return taken;
  if (taken.value === 'created') return ok(right);
  const isLeft = isOwnerGone((await textAt(right)) ?? '', asking.where, processAlive);
  return isLeft ? rightTo(path, text, asking, step + 1) : failed(path, `another process takes it now. When this message stays, delete ${right}`);
};

const removeOnly = async (path: string, text: string, asking: Asking): Promise<Result<void, FilesError>> => {
  const left = await leftAt(path, text);
  if (left === undefined) return failed(path, 'another process writes it now. Run again in one minute');
  const right = await rightTo(path, text, asking);
  if (!right.ok) return right;
  // The right is for the lock that was judged, and no other one: the text first, then its time.
  const isSame = (await textAt(path)) === text && (await leftAt(path, text)) === left;
  const removed = isSame ? await remove(path) : failed(path, 'another process has this lock now');
  await remove(right.value);
  return removed;
};

export const createLockFileAt = (path: string, write?: WriteNew): LockFile => ({
  create: async (text) => {
    try {
      await mkdir(dirname(path), { recursive: true });
    } catch (error) {
      return failed(path, error);
    }
    return exclusive(path, text, write);
  },
  read: async () => {
    const text = await textAt(path);
    if (text !== undefined) return ok(text);
    return (await isGone(path)) ? err({ kind: 'not-found', path, message: `no such file: ${path}` }) : err({ kind: 'read-failed', path, message: `cannot read ${path}` });
  },
  remove: async (only, where = '') => (only === undefined ? remove(path) : removeOnly(path, only, { where, write })),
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
