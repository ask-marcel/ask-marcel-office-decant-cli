// A prune lists the files under a folder with their sizes and times, and takes away the folders its
// deletes left empty. The Bun file API has no directory calls: the boundary carve-out of rule 20, as in
// `files-bun.ts`.
import { lstat, readdir, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { err, ok } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { formatError } from '../domain/utilities/format-error.ts';
import type { RemoveFile } from '../use-cases/ports/files.ts';
import type { DiskFile, PruneDisk } from '../use-cases/ports/prune-disk.ts';

const slashed = (path: string): string => path.replaceAll('\\', '/');

// Each file under a folder, links not followed: a link is listed as a file of its own, and its delete
// takes the link away, never what it points to. The entries go by name: `readdir` gives them in the
// order of the disk, which changes from one machine to the next.
const walk = async (folder: string): Promise<ReadonlyArray<DiskFile>> => {
  const entries = (await readdir(folder, { withFileTypes: true })).sort((left, right) => compareText(left.name, right.name));
  const found: DiskFile[] = [];
  for (const entry of entries) {
    const path = slashed(join(folder, entry.name));
    if (entry.isDirectory()) found.push(...(await walk(path)));
    else {
      const stats = await lstat(path);
      found.push({ path, size: stats.size, modified: stats.mtime.toISOString() });
    }
  }
  return found;
};

// The folders from `folder` up to `upTo`, not that one, each while it is empty.
const removeEmpty = async (folder: string, upTo: string): Promise<void> => {
  for (let at = folder; at.length > upTo.length && at.startsWith(`${upTo}/`); at = dirname(at)) {
    const removed = await rmdir(at).then(
      () => true,
      () => false
    );
    if (!removed) return;
  }
};

// `remove` comes in guarded: it deletes only inside the knowledge base.
export const createPruneDisk = (remove: RemoveFile): PruneDisk => ({
  remove,
  sizeOf: async (path) =>
    lstat(path).then(
      (stats) => stats.size,
      () => undefined
    ),
  tree: async (folder) => {
    try {
      return ok(await walk(folder));
    } catch (error) {
      return err({ kind: 'not-found', path: folder, message: formatError(error) });
    }
  },
  removeEmpty,
});
