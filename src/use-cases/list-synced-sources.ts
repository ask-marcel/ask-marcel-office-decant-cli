import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { kindOfFolder, restartOf } from '../domain/source-states.ts';
import type { SourceKind, SyncedSource } from '../domain/sync-state.ts';
import { parseSyncedSource } from '../domain/sync-state.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { StepError } from './ports/step-error.ts';
import { refusedFolder, refusedState } from './state-file.ts';

export const STATE_FILE_NAME = '.sync-state.json';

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

const damagedState = (path: string, folder: string, text: string): StepError => ({
  step: 'readState',
  cause: 'damaged',
  message:
    restartOf(folder, text) === undefined
      ? `${path} is damaged and does not say any more what it is the record of. The files of ${nameOf(folder)} stay, and no run brings anything new to them. Run ask-marcel-office-sync and choose ${nameOf(folder)} again.`
      : `${path} is damaged. A run that is no dry run keeps a copy of it and reads everything of this source again.`,
});

const readOne = async (deps: ListSyncedSourcesDeps, folder: string, tell: Tell): Promise<SyncedSource | undefined> => {
  const path = `${deps.kbRoot}/${folder}/${STATE_FILE_NAME}`;
  const text = await deps.files.readText(path);
  if (!text.ok) {
    if (text.error.kind !== 'not-found') tell(folder, refusedState(path, text.error));
    return undefined;
  }
  const parsed = parseJson(text.value);
  const source = parsed.ok ? parseSyncedSource(parsed.value) : parsed;
  if (source.ok) return source.value;
  tell(folder, damagedState(path, folder, text.value));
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
