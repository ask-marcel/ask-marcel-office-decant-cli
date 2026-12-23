import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { heldMessage, parseLock } from '../domain/store-lock.ts';
import { SETTINGS_FILE, parseKeptZone } from '../domain/sync-window.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { Files, FilesError } from '../use-cases/ports/files.ts';
import type { LockFile, ProcessAlive } from '../use-cases/ports/lock-file.ts';

// The two files a knowledge base holds from before the program had its name of today. This module and
// its test are the only code that knows the old name; both go one version after the change.
export const OLD_SETTINGS_FILE = '.decant.json';
export const OLD_LOCK_FILE = '.decant.lock';

const MOVED = 'ask-marcel-office-sync uses this folder now. Do not run decant here again, whatever its message says. Remove its package: ask-marcel-decant.';

export type OldFilesDeps = { readonly files: Files; readonly oldLock: LockFile; readonly alive: ProcessAlive; readonly kbRoot: string };

export type OldFilesRefused = { readonly kind: 'held' | 'move-failed'; readonly message: string };

// What stays at the old name after the move. A program of the old version with no settings reads every
// source from the start; with a file that names no reach it stops first, and its error names this file.
// The zone stays, for a program that only reads it.
const noticeOf = (settings: string): string => `${JSON.stringify({ movedTo: SETTINGS_FILE, message: MOVED, timezone: parseKeptZone(settings) }, undefined, 2)}\n`;

const isNotice = (text: string): boolean => {
  const raw = parseJson(text);
  return raw.ok && typeof raw.value === 'object' && raw.value !== null && 'movedTo' in raw.value;
};

// The settings, and the file they are in. A run that writes gives an old file its new name first; a dry
// run writes nothing, so it finds the old file and reads it there.
export const readSettings = async (files: Pick<Files, 'readText'>, kbRoot: string): Promise<Result<{ readonly path: string; readonly text: string }, FilesError>> => {
  const path = `${kbRoot}/${SETTINGS_FILE}`;
  const text = await files.readText(path);
  if (text.ok) return ok({ path, text: text.value });
  if (text.error.kind !== 'not-found') return text;
  const oldPath = `${kbRoot}/${OLD_SETTINGS_FILE}`;
  const old = await files.readText(oldPath);
  return old.ok && !isNotice(old.value) ? ok({ path: oldPath, text: old.value }) : text;
};

const isThere = async (files: Files, path: string): Promise<boolean> => {
  const there = await files.exists(path);
  return there.ok && there.value;
};

// Settings at the new name with nothing at the old one: a run that was killed between the move and its
// notice, or a knowledge base that never had an old file. Nothing in the folder tells the two apart, so
// both get the notice: it is harmless in the second, and stops an old program there too.
const giveNotice = async (files: Files, from: string, to: string): Promise<void> => {
  const settings = await files.readText(to);
  if (settings.ok) await files.writeText(from, noticeOf(settings.value));
};

// The settings of a move that was killed before it removed the old file: the same text at both names.
const isLeftOver = async (files: Files, to: string, old: string): Promise<boolean> => {
  const settings = await files.readText(to);
  return settings.ok && settings.value === old;
};

const giveNewName = async (files: Files, from: string, to: string, settings: string): Promise<Result<void, OldFilesRefused>> => {
  const moved = await files.move(from, to);
  // A notice that cannot be written stops no run: the settings are safe, and the next run writes it.
  if (moved.ok) await files.writeText(from, noticeOf(settings));
  // The move is refused when settings are at the new name already, also from a run of the same moment.
  if (moved.ok || (await isThere(files, to))) return ok(undefined);
  return err({ kind: 'move-failed', message: `cannot rename ${from} to ${to}: ${moved.error.message}` });
};

const moveSettings = async (files: Files, kbRoot: string): Promise<Result<void, OldFilesRefused>> => {
  const from = `${kbRoot}/${OLD_SETTINGS_FILE}`;
  const to = `${kbRoot}/${SETTINGS_FILE}`;
  const there = await files.exists(from);
  if (!there.ok) return ok(undefined);
  const old = there.value ? await files.readText(from) : undefined;
  if (old === undefined || (old.ok && (await isLeftOver(files, to, old.value)))) {
    await giveNotice(files, from, to);
    return ok(undefined);
  }
  if (old.ok && isNotice(old.value)) return ok(undefined);
  return giveNewName(files, from, to, old.ok ? old.value : '');
};

// Before anything of the knowledge base is read, and only while this run holds its lock: a version under the old name that writes now is
// waited for as any other process is, and the settings go to their new name one time. Settings already
// at the new name win, and the old file then stays as it is. A move that fails stops the run: without
// its settings a run would ask again how far back to reach.
export const takeOverOldFiles = async ({ files, oldLock, alive, kbRoot }: OldFilesDeps): Promise<Result<void, OldFilesRefused>> => {
  const text = await oldLock.read();
  const held = text.ok ? parseLock(text.value) : undefined;
  if (held !== undefined && alive(held.pid)) return err({ kind: 'held', message: heldMessage(kbRoot, held, OLD_LOCK_FILE) });
  if (text.ok) await oldLock.remove();
  return moveSettings(files, kbRoot);
};
