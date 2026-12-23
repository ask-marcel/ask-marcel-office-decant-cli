import type { Change } from './change-row.ts';
import { relativeTo } from './index-page.ts';
import type { PruneUnit } from './prune-mail.ts';
import { keepKey } from './prune-rule.ts';
import { compareText } from './utilities/compare-text.ts';

// A file under a folder as the disk lists it.
export type FolderFile = { readonly path: string; readonly modified: string };

// `2026-10-13`, or `2026-10-13-2` for the second set of that day.
const DAY_FOLDER = /^(\d{4}-\d{2}-\d{2})(?:-\d+)?$/;

// A day written as the sync writes one, which is a day of the calendar.
export const isDay = (day: string): boolean => !Number.isNaN(Date.parse(day)) && new Date(Date.parse(day)).toISOString().slice(0, 10) === day;

const unitOf = (
  sourceKind: 'archive' | 'picked',
  source: string,
  key: string,
  note: string,
  files: ReadonlyArray<string>,
  age: string | undefined,
  ageLabel: string
): PruneUnit => {
  const row: Change = { sourceKind, source, key, kind: 'pruned', what: [], who: 'unknown', path: note };
  const facts = age === undefined ? { key: keepKey(sourceKind, source, key), unknown: 'date not known' } : { key: keepKey(sourceKind, source, key), age };
  return { facts, note, files, row, ageLabel };
};

// Each day folder of the archive, aged by its day. A folder whose name is not a day is no unit.
export const archiveUnits = (kbRoot: string, folders: ReadonlyArray<{ readonly name: string; readonly files: ReadonlyArray<string> }>): ReadonlyArray<PruneUnit> =>
  folders.flatMap(({ name, files }) => {
    const day = DAY_FOLDER.exec(name)?.[1] ?? '';
    if (!isDay(day)) return [];
    return [unitOf('archive', '_archive', name, relativeTo(kbRoot, `${kbRoot}/_archive/${name}`), files, day, 'moved aside on')];
  });

const latest = (files: ReadonlyArray<FolderFile>): string | undefined =>
  files.some((file) => file.modified.length === 0)
    ? undefined
    : files.map((file) => file.modified).reduce<string | undefined>((top, at) => (top === undefined || at > top ? at : top), undefined);

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

// A folder that a saved email or an archive unpacked into holds the original under its own name, or its
// note: the folder is the unit, whole.
const unpackedFolders = (files: ReadonlyArray<FolderFile>): ReadonlyArray<string> => {
  const folders = new Set(files.map((file) => folderOf(file.path)));
  return [...folders].filter((folder) => files.some((file) => file.path === `${folder}/${nameOf(folder)}` || file.path === `${folder}/${nameOf(folder)}.md`));
};

const under = (path: string, base: string): boolean => path === base || path.startsWith(`${base}.`) || path.startsWith(`${base}/`);

// The units of a folder of picked items: each unpacked folder whole, and each note with the files under
// its name (its PDF, its original, its pictures). A file that falls under no note is no unit.
const pickedGroups = (files: ReadonlyArray<FolderFile>): ReadonlyArray<{ readonly base: string; readonly note: string; readonly files: ReadonlyArray<FolderFile> }> => {
  const folders = unpackedFolders(files).toSorted(compareText);
  const whole = folders.filter((folder) => !folders.some((outer) => outer !== folder && folder.startsWith(`${outer}/`)));
  const loose = files.filter((file) => !whole.some((folder) => file.path.startsWith(`${folder}/`)));
  const notes = loose.filter((file) => file.path.endsWith('.md') && !folderOf(file.path).endsWith('.media')).map((file) => file.path.slice(0, -'.md'.length));
  return [
    ...whole.map((folder) => ({ base: folder, note: folder, files: files.filter((file) => file.path.startsWith(`${folder}/`)) })),
    ...notes.map((base) => ({
      base,
      note: `${base}.md`,
      files: loose.filter((file) => under(file.path, base) && !notes.some((other) => other.length > base.length && under(file.path, other))),
    })),
  ];
};

// The items `ask-marcel-office-sync get` fetched, aged by the latest time one of their files was written. A unit with a
// file whose time ask-marcel-office-sync cannot read stays.
export const pickedUnits = (
  kbRoot: string,
  threads: ReadonlyArray<{ readonly folder: string; readonly files: ReadonlyArray<FolderFile> }>,
  picked: ReadonlyArray<FolderFile>
): ReadonlyArray<PruneUnit> => {
  const root = `${kbRoot}/Picked`;
  const threadUnits = threads.map(({ folder, files }) => {
    const key = relativeTo(root, folder);
    return unitOf(
      'picked',
      'Picked',
      key,
      relativeTo(kbRoot, folder),
      files.map((file) => file.path),
      latest(files),
      'written'
    );
  });
  const fileUnits = pickedGroups(picked).map((group) =>
    unitOf(
      'picked',
      'Picked',
      relativeTo(root, group.note),
      relativeTo(kbRoot, group.note),
      group.files.map((file) => file.path),
      latest(group.files),
      'written'
    )
  );
  return [...threadUnits, ...fileUnits];
};
