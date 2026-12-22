import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { heldMessage, parseLock } from '../domain/store-lock.ts';
import type { Files } from '../use-cases/ports/files.ts';
import type { LockFile, ProcessAlive } from '../use-cases/ports/lock-file.ts';
import { SETTINGS_FILE } from './kept-zone.ts';

// The two files a knowledge base holds from before the program had its name of today. This module and
// its test are the only code that knows the old name; both go one version after the change.
export const OLD_SETTINGS_FILE = '.decant.json';
export const OLD_LOCK_FILE = '.decant.lock';

export type OldFilesDeps = { readonly files: Files; readonly oldLock: LockFile; readonly alive: ProcessAlive; readonly kbRoot: string };

export type OldFilesRefused = { readonly kind: 'held' | 'move-failed'; readonly message: string };

const isThere = async (files: Files, path: string): Promise<boolean> => {
  const there = await files.exists(path);
  return there.ok && there.value;
};

// Before anything of the knowledge base is read: a version under the old name that writes now is
// waited for as any other process is, and the settings go to their new name one time. Settings already
// at the new name win, and the old file then stays as it is. A move that fails stops the run: without
// its settings a run would ask again how far back to reach.
export const takeOverOldFiles = async ({ files, oldLock, alive, kbRoot }: OldFilesDeps): Promise<Result<void, OldFilesRefused>> => {
  const text = await oldLock.read();
  const held = text.ok ? parseLock(text.value) : undefined;
  if (held !== undefined && alive(held.pid)) return err({ kind: 'held', message: heldMessage(kbRoot, held, OLD_LOCK_FILE) });
  if (text.ok) await oldLock.remove();
  const from = `${kbRoot}/${OLD_SETTINGS_FILE}`;
  const to = `${kbRoot}/${SETTINGS_FILE}`;
  if (!(await isThere(files, from))) return ok(undefined);
  const moved = await files.move(from, to);
  // The move is refused when settings are at the new name already, also from a run of the same moment.
  if (moved.ok || (await isThere(files, to))) return ok(undefined);
  return err({ kind: 'move-failed', message: `cannot rename ${from} to ${to}: ${moved.error.message}` });
};
