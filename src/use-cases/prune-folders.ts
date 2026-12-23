import { archiveUnits, pickedUnits } from '../domain/prune-folders.ts';
import type { FolderFile } from '../domain/prune-folders.ts';
import type { PruneUnit } from '../domain/prune-mail.ts';
import { ok } from '../domain/result.ts';
import type { Files } from './ports/files.ts';
import type { PruneDisk } from './ports/prune-disk.ts';
import type { SourcePrune } from './prune-steps.ts';

export type FolderPruneDeps = { readonly files: Pick<Files, 'listDirectoryNames'>; readonly disk: PruneDisk; readonly kbRoot: string };

const filesUnder = async (deps: FolderPruneDeps, folder: string): Promise<ReadonlyArray<FolderFile>> => {
  const listed = await deps.disk.tree(folder);
  return listed.ok ? listed.value : [];
};

const namesUnder = async (deps: FolderPruneDeps, folder: string): Promise<ReadonlyArray<string>> => {
  const listed = await deps.files.listDirectoryNames(folder);
  return listed.ok ? listed.value : [];
};

// A folder that keeps no state: its units go with their row first, then their files. A run killed
// during the deletes leaves part of a unit, which the next prune finds as old as before.
const noState = (name: string, root: string, units: ReadonlyArray<PruneUnit>): ReadonlyArray<SourcePrune> =>
  units.length === 0 ? [] : [{ name, root, units, owed: [], commit: async () => ok(undefined), indexes: async () => undefined }];

// The day folders of `_archive/`.
export const archivePrunes = async (deps: FolderPruneDeps): Promise<ReadonlyArray<SourcePrune>> => {
  const root = `${deps.kbRoot}/_archive`;
  const folders = await Promise.all((await namesUnder(deps, root)).map(async (name) => ({ name, files: (await filesUnder(deps, `${root}/${name}`)).map((file) => file.path) })));
  return noState('_archive', root, archiveUnits(deps.kbRoot, folders));
};

// What `ask-marcel-office-sync get` fetched: each thread folder under `Picked/Mailbox/threads/`, and each file under
// `Picked/Files/` and `Picked/Local/`. The pictures of `Picked/Mailbox/_inline/` stay: no state says
// which thread shows them.
export const pickedPrunes = async (deps: FolderPruneDeps): Promise<ReadonlyArray<SourcePrune>> => {
  const root = `${deps.kbRoot}/Picked`;
  const threadsRoot = `${root}/Mailbox/threads`;
  const threads = await Promise.all(
    (await namesUnder(deps, threadsRoot)).map(async (name) => ({ folder: `${threadsRoot}/${name}`, files: await filesUnder(deps, `${threadsRoot}/${name}`) }))
  );
  const picked = [...(await filesUnder(deps, `${root}/Files`)), ...(await filesUnder(deps, `${root}/Local`))];
  return noState('Picked', root, pickedUnits(deps.kbRoot, threads, picked));
};
