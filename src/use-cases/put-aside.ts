import { causeOf } from '../domain/aside-ledger.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import type { Clock } from './ports/clock.ts';
import type { Files, FilesError } from './ports/files.ts';

export type NotPutAside = { readonly path: string; readonly error: FilesError };

// Where a source hands the files it lets go that would not move under the archive: no record names
// them any more, so this is what keeps the move owed. A file a source keeps is never handed here.
export type WriteDown = (missed: ReadonlyArray<NotPutAside>) => Promise<void>;

// Absent `writeDown`, a file that would not move is only logged by its source.
export type PutAsideDeps = {
  readonly files: Pick<Files, 'exists' | 'move' | 'listDirectoryNames'>;
  readonly clock: Clock;
  readonly kbRoot: string;
  readonly writeDown?: WriteDown;
  // When the source last saved its state. Absent or empty, no copy that a stopped run left is looked for.
  readonly lastRun?: string;
};

const DAY_LENGTH = 10;

// Enough for every edit of one day many times over; past it the last folder is used as it stands.
const MOST_FOLDERS = 100;

const relativeOf = (kbRoot: string, path: string): string => (path.startsWith(`${kbRoot}/`) ? path.slice(kbRoot.length + 1) : path);

type FolderDeps = Pick<PutAsideDeps, 'clock' | 'kbRoot'> & { readonly files: Pick<Files, 'exists'> };

const isFree = async (deps: FolderDeps, folder: string, outputs: ReadonlyArray<string>): Promise<boolean> => {
  const held = await Promise.all(outputs.map((output) => deps.files.exists(`${folder}/${relativeOf(deps.kbRoot, output)}`)));
  return held.every((answer) => answer.ok && !answer.value);
};

// `<day>`, then `<day>-2`, `<day>-3`: the first day folder that holds none of the set.
const folderFor = async (deps: FolderDeps, outputs: ReadonlyArray<string>): Promise<string> => {
  const day = deps.clock.nowIso().slice(0, DAY_LENGTH);
  let folder = `${deps.kbRoot}/_archive/${day}`;
  for (let count = 2; count <= MOST_FOLDERS && !(await isFree(deps, folder, outputs)); count += 1) folder = `${deps.kbRoot}/_archive/${day}-${count}`;
  return folder;
};

// Where a copy of a file that stays at its place goes under the archive.
export const placeAside = async (deps: FolderDeps, path: string): Promise<string> => `${await folderFor(deps, [path])}/${relativeOf(deps.kbRoot, path)}`;

// The folders of the archive, the newest first: by the day, then by the number after it.
const DAY_FOLDER = /^(\d{4}-\d{2}-\d{2})(?:-(\d+))?$/;

const newestFirst = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
  names
    .flatMap((name) => {
      const [, day, count] = DAY_FOLDER.exec(name) ?? [];
      return day === undefined ? [] : [{ name, day, count: Number(count ?? 1) }];
    })
    .toSorted((left, right) => compareText(right.day, left.day) || right.count - left.count)
    .map((folder) => folder.name);

// The newest copy of a path under the archive that a stopped run can have made. Such a run moved the
// file there and did not record it, so the state still names the place the file left. It did so on the
// day of the last save or later, in the same UTC days as the folders. An older copy is another version,
// or another document of that name, and must not stand for this one.
export const lastAside = async (deps: Pick<PutAsideDeps, 'files' | 'kbRoot' | 'lastRun'>, path: string): Promise<string | undefined> => {
  const since = (deps.lastRun ?? '').slice(0, DAY_LENGTH);
  if (since === '') return undefined;
  const archive = `${deps.kbRoot}/_archive`;
  const folders = await deps.files.listDirectoryNames(archive);
  for (const folder of folders.ok ? newestFirst(folders.value).filter((name) => name.slice(0, DAY_LENGTH) >= since) : []) {
    const copy = `${archive}/${folder}/${relativeOf(deps.kbRoot, path)}`;
    const held = await deps.files.exists(copy);
    if (held.ok && held.value) return copy;
  }
  return undefined;
};

// Where a file that would not move is already, when it is not at its place.
const movedBefore = async (deps: PutAsideDeps, path: string): Promise<string | undefined> => {
  const there = await deps.files.exists(path);
  return there.ok && !there.value ? lastAside(deps, path) : undefined;
};

export type Move = { readonly from: string; readonly to: string };

// What a set put aside became: where each file went, and the ones that would not move.
export type SetAside = { readonly moved: ReadonlyArray<Move>; readonly failed: ReadonlyArray<NotPutAside> };

// What an item held goes under `_archive/<day of the run>/`, at the path it had in the knowledge
// base: an old copy is found by its own path one level down, and the day says when it stopped being
// current. A day that already holds one of these paths sends the whole set to the next free folder,
// so nothing put aside is ever written over, and a document stays beside its pictures. A file that a
// stopped run put aside already counts as moved, to where it is.
export const setAside = async (deps: PutAsideDeps, outputs: ReadonlyArray<string>): Promise<SetAside> => {
  if (outputs.length === 0) return { moved: [], failed: [] };
  const folder = await folderFor(deps, outputs);
  const moved: Move[] = [];
  const failed: NotPutAside[] = [];
  for (const output of outputs) {
    const to = `${folder}/${relativeOf(deps.kbRoot, output)}`;
    const done = await deps.files.move(output, to);
    const landed = done.ok ? to : await movedBefore(deps, output);
    if (landed !== undefined) moved.push({ from: output, to: landed });
    else if (!done.ok) failed.push({ path: output, error: done.error });
  }
  return { moved, failed };
};

// A set its source lets go, the record that named it gone or naming other files now: what would not
// move is written down.
export const letGo = async (deps: PutAsideDeps, aside: SetAside): Promise<void> => {
  await deps.writeDown?.(aside.failed);
};

// What an item held, put aside for good: the item is gone, or its files are other ones now.
export const putAside = async (deps: PutAsideDeps, outputs: ReadonlyArray<string>): Promise<ReadonlyArray<NotPutAside>> => {
  const aside = await setAside(deps, outputs);
  await letGo(deps, aside);
  return aside.failed;
};

// Why an item was left out or could not be read, with where the version before it went: the folder of the
// run under the archive, since the item is no longer where it was.
export const withEarlier = (kbRoot: string, reason: string, aside: SetAside): string => {
  const to = aside.moved[0]?.to;
  return to === undefined ? reason : `${reason}. Its earlier version is in ${relativeOf(kbRoot, to).split('/').slice(0, 2).join('/')}/.`;
};

// The files a set put aside go back where they were: the edit they made room for did not land, and
// the version before it is still the current one.
export const putBack = async (deps: Pick<PutAsideDeps, 'files'>, aside: SetAside): Promise<ReadonlyArray<NotPutAside>> => {
  const failed: NotPutAside[] = [];
  for (const move of aside.moved) {
    const done = await deps.files.move(move.to, move.from);
    if (!done.ok) failed.push({ path: move.from, error: done.error });
  }
  return failed;
};

// A file of the set that would not move and is still on disk stands in the way of a write to the same
// path: written over, the version before would be lost. The reason says why the write waits.
export const heldInPlace = async (deps: Pick<PutAsideDeps, 'files'>, aside: SetAside): Promise<string | undefined> => {
  for (const missed of aside.failed) {
    const still = await deps.files.exists(missed.path);
    if (still.ok && still.value) return `its earlier version would not move to _archive/: ${causeOf(missed.error)}`;
  }
  return undefined;
};
