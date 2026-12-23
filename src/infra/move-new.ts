// An exclusive copy (`COPYFILE_EXCL`) is not in the Bun file API: the boundary carve-out of rule 20, as in `files-bun.ts`.
import { constants, copyFile, rm } from 'node:fs/promises';
import { err, ok } from '../domain/result.ts';
import { formatError } from '../domain/utilities/format-error.ts';
import type { Files } from '../use-cases/ports/files.ts';

// A move that the system itself refuses when a file is at `to`, in one step with the copy. The move of `files-bun.ts`
// looks first and renames then, so two processes can both see no file, and the second one replaces the first one's.
export const moveToNew: Files['move'] = async (from, to) => {
  try {
    await copyFile(from, to, constants.COPYFILE_EXCL);
    await rm(from);
    return ok(undefined);
  } catch (error) {
    return err({ kind: 'write-failed', path: to, message: formatError(error) });
  }
};
