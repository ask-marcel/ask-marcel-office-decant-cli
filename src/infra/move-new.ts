// A copy, a hard link and a rename are not in the Bun file API: the boundary carve-out of rule 20, as in `files-bun.ts`.
import { copyFile, link, rename, rm } from 'node:fs/promises';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { formatError } from '../domain/utilities/format-error.ts';
import type { Files, FilesError } from '../use-cases/ports/files.ts';

type Paths = (from: string, to: string) => Promise<void>;

export type MoveNewIo = { readonly copy: Paths; readonly link: Paths };

const DISK: MoveNewIo = { copy: copyFile, link };

// The whole copy gets the last name in one step, and the system refuses it when a file is there. A disk with no hard
// links (FAT, some shares) takes a rename: only a run that holds the knowledge base moves its settings.
const giveName = async (io: MoveNewIo, beside: string, to: string): Promise<void> => {
  try {
    await io.link(beside, to);
  } catch (error) {
    if (await Bun.file(to).exists()) throw error;
    await rename(beside, to);
  }
};

// A move to a name that no file has. The move of `files-bun.ts` looks first and renames then, so two processes can both
// see no file, and the second one replaces the first one's. The copy is made beside the last name: a full disk or a
// kill leaves no part of a file there, and the file at `from` stays until the new one is whole.
export const createMoveToNew =
  (io: MoveNewIo = DISK): Files['move'] =>
  async (from, to): Promise<Result<void, FilesError>> => {
    const beside = `${to}.${process.pid}-${crypto.randomUUID()}.tmp`;
    try {
      await io.copy(from, beside);
      await giveName(io, beside, to);
      await rm(from);
      return ok(undefined);
    } catch (error) {
      return err({ kind: 'write-failed', path: to, message: formatError(error) });
    } finally {
      // A rest that cannot be removed changes nothing: no run reads it.
      await Promise.allSettled([rm(beside, { force: true })]);
    }
  };

export const moveToNew = createMoveToNew();
