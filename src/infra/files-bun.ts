// Bun has no primitive for directories: `Bun.file(dir).exists()` answers "is a file", and there is
// no rename and no flush. `node:fs/promises` takes those calls, the removal of a folder a move left empty, and the
// removal of a run folder past its days kept, and the append to a change file with what takes a failed
// one back, which the Bun file API cannot do: the boundary carve-out in rule 20. Every file read,
// write and removal below stays on the Bun file API.
import { appendFile, mkdir, open, readdir, rename, rm, rmdir, stat, truncate } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { WINDOWS_PATH_LIMIT } from '../domain/kb-path.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { formatError } from '../domain/utilities/format-error.ts';
import type { AppendText, Files, FilesError, RemoveFolder } from '../use-cases/ports/files.ts';

// Windows answers a path that is too long with `ENOENT: no such file or directory`, which sends the
// reader looking for a folder that was never missing, so the length is said beside it. The length is
// the one of the path Windows refused, as it was written: Windows counts a short folder name such as
// `VINCEN~1` as written, and does not count the long name.
const lengthNote = (path: string, platform: string): string => {
  const length = resolve(path).length;
  return platform === 'win32' && length > WINDOWS_PATH_LIMIT ? ` (the path has ${length} characters, and Windows accepts at most ${WINDOWS_PATH_LIMIT})` : '';
};

// `refused` is the path the failed call was given: for a write, the file beside the path, which is
// longer than the path.
const writeFailed = (path: string, error: unknown, platform: string, refused = path): Result<never, FilesError> =>
  err({ kind: 'write-failed', path, message: `${formatError(error)}${lengthNote(refused, platform)}` });

const codeOf = (error: unknown): string => (typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '');

// Only these say that nothing is there. Any other answer (no rights, a file that another program holds, a fault of the
// disk) is a refusal: taken for "not there", a sync would start again from nothing over what the disk still has.
const NOT_THERE = new Set(['ENOENT', 'ENOTDIR']);

const readFailed = (path: string, error: unknown, missing: string): Result<never, FilesError> =>
  NOT_THERE.has(codeOf(error)) ? err({ kind: 'not-found', path, message: missing }) : err({ kind: 'read-failed', path, message: formatError(error) });

const readAt = async <T>(path: string, read: () => Promise<T>): Promise<Result<T, FilesError>> => {
  try {
    return ok(await read());
  } catch (error) {
    return readFailed(path, error, `no such file: ${path}`);
  }
};

const readTextAt = async (path: string): Promise<Result<string, FilesError>> => readAt(path, async () => Bun.file(path).text());

const readBytesAt = async (path: string): Promise<Result<Uint8Array, FilesError>> => readAt(path, async () => Bun.file(path).bytes());

const existsAt = async (path: string): Promise<Result<boolean, FilesError>> => {
  const there = await readAt(path, async () => (await stat(path)).isFile());
  return !there.ok && there.error.kind === 'not-found' ? ok(false) : there;
};

const listDirectoryNamesAt = async (path: string): Promise<Result<ReadonlyArray<string>, FilesError>> => {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return ok(entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
  } catch (error) {
    return readFailed(path, error, formatError(error));
  }
};

// Beside the file, under a name nothing else takes: eight characters, inside the room the names are
// planned with for what ask-marcel-office-sync adds after them.
const besideOf = (path: string): string => `${path}.~${crypto.randomUUID().slice(0, 6)}`;

// A file another program holds open for a moment (OneDrive uploading it, a virus scanner reading it)
// refuses the rename on Windows, so a refused rename is tried again a few times before it counts.
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_TRIES = 5;

const flushAt = async (path: string): Promise<void> => {
  const file = await open(path, 'r+');
  try {
    await file.datasync();
  } finally {
    await file.close();
  }
};

// The flush, the rename and the wait between its tries, passed in so a test can hold a file open the way
// another program does on Windows, or fill the disk.
export type Renaming = {
  readonly rename: (from: string, to: string) => Promise<void>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly flush?: (path: string) => Promise<void>;
};

const ON_DISK: Renaming = { rename, sleep: async (ms) => Bun.sleep(ms) };

// What a flush says when the content did not reach the disk. Some disks know no flush, and a virus scanner can hold the
// new file for a moment: the file is as good there as it was without one.
const NOT_KEPT = new Set(['EIO', 'ENOSPC', 'EDQUOT']);

const flushed = async ({ flush = flushAt }: Renaming, path: string): Promise<void> => {
  try {
    await flush(path);
  } catch (error) {
    if (NOT_KEPT.has(codeOf(error))) throw error;
  }
};

// The same, with a look in front of each rename: a write and a move put their file in its place by a rename.
export const renamingAfter = (before: () => Promise<void>): Renaming => ({
  ...ON_DISK,
  rename: async (from, to) => {
    await before();
    await rename(from, to);
  },
});

const renameOver = async (io: Renaming, from: string, to: string, tries: number): Promise<void> => {
  try {
    await io.rename(from, to);
  } catch (error) {
    if (tries <= 1 || !HELD.has(codeOf(error))) throw error;
    await io.sleep(50 * 2 ** (RENAME_TRIES - tries));
    await renameOver(io, from, to, tries - 1);
  }
};

// Written beside its place, then renamed over it, so a run stopped halfway leaves the old file or the
// new one, never half of one. The content is flushed first: after a power cut, a disk that kept the rename and not
// the content would leave an empty file under the good name. Bun.write creates the parent folders on its own, so only a move needs
// one made first.
const write = async (io: Renaming, path: string, contents: string | Uint8Array, platform: string): Promise<Result<void, FilesError>> => {
  const beside = besideOf(path);
  try {
    await Bun.write(beside, contents);
    await flushed(io, beside);
    await renameOver(io, beside, path, RENAME_TRIES);
    return ok(undefined);
  } catch (error) {
    // What the failed write left beside the file goes, if it was made at all. A folder that is not
    // one refuses even that, and the failure to report is the write's.
    await Bun.file(beside)
      .delete()
      .catch(() => undefined);
    return writeFailed(path, error, platform, beside);
  }
};

// The deepest folder two paths share.
const sharedFolder = (from: string, to: string): string => {
  const left = dirname(from).split('/');
  const right = dirname(to).split('/');
  let at = 0;
  while (at < left.length && left[at] === right[at]) at += 1;
  return left.slice(0, at).join('/');
};

// The folders a move leaves empty go with it, from the one it left up to the one the two paths
// share: the last file of a folder put aside leaves no empty folder behind. A folder that still holds something refuses to go, and ends the climb.
const removeEmptied = async (from: string, to: string): Promise<void> => {
  const shared = sharedFolder(from, to);
  for (let folder = dirname(from); folder.length > shared.length && folder !== dirname(folder); folder = dirname(folder)) {
    const removed = await rmdir(folder).then(
      () => true,
      () => false
    );
    if (!removed) return;
  }
};

// A move never takes the place of a file already there. What stands in the way belongs to another
// item, and a move refused is tried again by a later run, where a file written over is gone.
const moveTo = async (io: Renaming, from: string, to: string, platform: string): Promise<Result<void, FilesError>> => {
  const held = await existsAt(to);
  if (!held.ok) return err({ kind: 'write-failed', path: to, message: `${held.error.message}${lengthNote(to, platform)}` });
  if (held.value) return err({ kind: 'write-failed', path: to, message: `a file is already at ${to}` });
  try {
    await mkdir(dirname(to), { recursive: true });
    await renameOver(io, from, to, RENAME_TRIES);
  } catch (error) {
    return writeFailed(to, error, platform);
  }
  await removeEmptied(from, to);
  return ok(undefined);
};

// A folder and all it holds. `force` makes a folder that is not there no error.
export const removeFolderAt: RemoveFolder = async (path) => {
  try {
    await rm(path, { recursive: true, force: true });
    return ok(undefined);
  } catch (error) {
    return err({ kind: 'write-failed', path, message: formatError(error) });
  }
};

// The append, the size before it, and the cut that takes a failed one back, passed in so a test can fill
// the disk part way.
export type Appending = {
  readonly append: (path: string, text: string) => Promise<void>;
  readonly sizeOf: (path: string) => Promise<number>;
  readonly truncate: (path: string, size: number) => Promise<void>;
};

const APPEND_ON_DISK: Appending = { append: async (path, text) => appendFile(path, text), sizeOf: async (path) => (await stat(path)).size, truncate };

// Zero only when the file is not there. Any other refusal is thrown, so a file that holds lines is
// never taken for an empty one and deleted.
const sizeAt = async (io: Appending, path: string): Promise<number> => {
  try {
    return await io.sizeOf(path);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return 0;
    throw error;
  }
};

const endsOpen = async (path: string, size: number): Promise<boolean> =>
  size > 0 &&
  (await Bun.file(path)
    .slice(size - 1, size)
    .text()) !== '\n';

// A write that fails part way, on a full disk, leaves a half line, and the next line would go on
// behind it as one line nobody can read. So the file goes back to what it was before, and one that
// was not there goes. When the disk refuses that too, the next line starts on a line of its own.
const takeBack = async (io: Appending, path: string, size: number): Promise<void> => (size === 0 ? rm(path, { force: true }) : io.truncate(path, size));

// Lines added at the end of a file, in one call, so a row is on disk before the state that follows it.
// The folder is made first: the first row of a run opens the folder of the run. One call at a time for
// one file: a call that fails would take back the lines of another.
export const createAppendText =
  (io: Appending = APPEND_ON_DISK): AppendText =>
  async (path, text) => {
    try {
      await mkdir(dirname(path), { recursive: true });
      const size = await sizeAt(io, path);
      const open = await endsOpen(path, size);
      try {
        await io.append(path, open ? `\n${text}` : text);
      } catch (error) {
        await takeBack(io, path, size).catch(() => undefined);
        throw error;
      }
      return ok(undefined);
    } catch (error) {
      return err({ kind: 'write-failed', path, message: formatError(error) });
    }
  };

export const appendTextAt: AppendText = createAppendText();

// The platform is the one a failed write is explained for; a test names it, a run takes this one's.
export const createBunFiles = (platform: string = process.platform, io: Renaming = ON_DISK): Files => ({
  readText: readTextAt,
  readBytes: readBytesAt,
  listDirectoryNames: listDirectoryNamesAt,
  writeText: async (path, content) => write(io, path, content, platform),
  writeBytes: async (path, bytes) => write(io, path, bytes, platform),
  move: async (from, to) => moveTo(io, from, to, platform),
  exists: existsAt,
});
