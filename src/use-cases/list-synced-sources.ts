import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { kindOfFolder } from '../domain/source-states.ts';
import type { SourceKind, SyncedSource } from '../domain/sync-state.ts';
import { parseSyncedSource } from '../domain/sync-state.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { StepError } from './ports/step-error.ts';
import { STATE_FILE_NAME, refusedFolder, refusedState } from './state-file.ts';
import { restartAt } from './cursor-files.ts';

export { STATE_FILE_NAME };

export type ListSyncedSourcesDeps = {
  readonly files: Files;
  readonly logger: Logger;
  readonly kbRoot: string;
};

// A source that is in the copy and whose state cannot be used: it stays out of the list, and `error` says why.
export type UnusableSource = { readonly kind: SourceKind; readonly folder: string; readonly name: string; readonly error: StepError };

export type ListSyncedSources = (told?: (one: UnusableSource) => void) => Promise<Result<ReadonlyArray<SyncedSource>, StepError>>;

type Tell = (folder: string, error: StepError) => void;

const nameOf = (folder: string): string => folder.split('/').at(-1) ?? folder;

const ARCHIVE_FOLDER = '_archive';

// The newest copy of a record that an earlier run put aside.
const archivedState = async ({ files, kbRoot }: ListSyncedSourcesDeps, folder: string): Promise<string | undefined> => {
  const days = await files.listDirectoryNames(`${kbRoot}/${ARCHIVE_FOLDER}`);
  for (const day of days.ok ? days.value.toSorted(compareText).toReversed() : []) {
    const path = `${kbRoot}/${ARCHIVE_FOLDER}/${day}/${folder}/${STATE_FILE_NAME}`;
    const there = await files.exists(path);
    if (there.ok && there.value) return path;
  }
  return undefined;
};

const damagedState = async (deps: ListSyncedSourcesDeps, folder: string, text: string): Promise<StepError> => {
  const path = `${deps.kbRoot}/${folder}/${STATE_FILE_NAME}`;
  const restart = await restartAt(deps.files, deps.kbRoot, folder, text);
  if (!restart.ok) return refusedState(restart.error);
  if (restart.value !== undefined)
    return { step: 'readState', cause: 'damaged', message: `${path} is damaged. A run that is no dry run keeps a copy of it and reads everything of this source again.` };
  const kept = await archivedState(deps, folder);
  const name = nameOf(folder);
  const where = kept === undefined ? '' : ` The damaged one is kept in ${kept}.`;
  return {
    step: 'readState',
    cause: 'damaged',
    message:
      `${path} is damaged and does not say any more what it is the record of.${where} The files of ${name} stay, and no run brings anything new to them. ` +
      `Run ask-marcel-office-sync and choose ${name} again. If ${name} has another name in Microsoft 365 now, choose it under that name, and move the folder ${deps.kbRoot}/${folder} out of your copy.`,
  };
};

const readOne = async (deps: ListSyncedSourcesDeps, folder: string, tell: Tell): Promise<SyncedSource | undefined> => {
  const path = `${deps.kbRoot}/${folder}/${STATE_FILE_NAME}`;
  const text = await deps.files.readText(path);
  if (!text.ok) {
    if (text.error.kind !== 'not-found') tell(folder, refusedState(text.error));
    return undefined;
  }
  const parsed = parseJson(text.value);
  const source = parsed.ok ? parseSyncedSource(parsed.value) : parsed;
  if (source.ok) return source.value;
  tell(folder, await damagedState(deps, folder, text.value));
  return warnUnreadable(deps, folder, source.error.kind);
};

const warnUnreadable = (deps: ListSyncedSourcesDeps, folder: string, cause: string): undefined => {
  deps.logger.warn('sync-state.unreadable', { folder, cause });
  return undefined;
};

// A top-level folder is either a source itself, which the mailbox is, or a category holding them,
// which every other one is. Trying the state file before listing the children tells the two apart
// without naming the categories here, so a category added to the picker needs no change in this file.
const sourcesUnder = async (deps: ListSyncedSourcesDeps, folder: string, tell: Tell): Promise<ReadonlyArray<SyncedSource>> => {
  const direct = await readOne(deps, folder, tell);
  if (direct !== undefined) return [direct];
  const children = await deps.files.listDirectoryNames(`${deps.kbRoot}/${folder}`);
  if (!children.ok) {
    if (children.error.kind !== 'not-found') tell(folder, refusedFolder(children.error));
    return [];
  }
  const found = await Promise.all(children.value.map((child) => readOne(deps, `${folder}/${child}`, tell)));
  return found.filter((source): source is SyncedSource => source !== undefined);
};

export const createListSyncedSources =
  (deps: ListSyncedSourcesDeps): ListSyncedSources =>
  async (told) => {
    const tell: Tell = (folder, error) => {
      const kind = kindOfFolder(folder) ?? kindOfFolder(`${folder}/`);
      if (kind !== undefined) told?.({ kind, folder, name: nameOf(folder), error });
    };
    const folders = await deps.files.listDirectoryNames(deps.kbRoot);
    if (!folders.ok) return folders.error.kind === 'not-found' ? ok([]) : err(refusedFolder(folders.error));
    const found = await Promise.all(folders.value.map((folder) => sourcesUnder(deps, folder, tell)));
    return ok(found.flat());
  };
