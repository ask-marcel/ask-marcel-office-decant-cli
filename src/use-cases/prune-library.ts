import { addressKindOf } from '../domain/address-kind.ts';
import { INDEX_FILE } from '../domain/index-page.ts';
import { safeSegment } from '../domain/kb-path.ts';
import { libraryIndexPage } from '../domain/library-index.ts';
import { libraryUnits, withoutItems } from '../domain/prune-library.ts';
import type { LinkHolders } from '../domain/prune-library.ts';
import { partsOf, withPruneMark, withReachNoted } from '../domain/prune-mark.ts';
import type { SiteState } from '../domain/site-state.ts';
import { serializeSiteState } from '../domain/site-state.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { linkHolders } from './prune-links.ts';
import type { SourcePruneDeps } from './prune-mailbox.ts';
import { saveState } from './prune-mailbox.ts';
import type { SourcePrune } from './prune-steps.ts';
import type { TaskPruneDeps } from './prune-tasks.ts';
import { STATE_FILE_NAME, resolveSite } from './sync-site.ts';

// The page of each library of the site, drawn again from the files left, as the sync draws it.
const writeLibraryPages = async (deps: SourcePruneDeps, root: string, state: SiteState): Promise<void> => {
  for (const drive of Object.values(state.drives)) {
    const libraryRoot = `${root}/${safeSegment(drive.name)}`;
    const path = `${libraryRoot}/${INDEX_FILE}`;
    const written = await deps.files.writeText(path, libraryIndexPage(drive.name, libraryRoot, drive, deps.timezone));
    if (!written.ok) deps.logger.warn('index.failed', { path, cause: written.error.kind });
  }
};

const libraryPrune = async (deps: SourcePruneDeps, source: SyncedSource, limit: string, links: LinkHolders | undefined): Promise<ReadonlyArray<SourcePrune>> => {
  const placed = await resolveSite(deps, { id: source.id, name: source.name, webUrl: source.webUrl ?? '' });
  // A state that the disk refuses names nothing to delete, and stays as it is for the next prune.
  if (!placed.ok) {
    deps.logger.warn('prune.state-unusable', { path: source.name, cause: placed.error.cause });
    return [];
  }
  const { segment, state } = placed.value;
  const root = `${deps.kbRoot}/${segment}`;
  const path = `${root}/${STATE_FILE_NAME}`;
  let current = state;
  return [
    {
      name: source.name,
      root,
      units: libraryUnits(current, { kbRoot: deps.kbRoot, source: source.name }, links),
      owed: current.pruneOwed ?? [],
      holds: (file) => Object.values(current.drives).some((drive) => Object.values(drive.items).some((entry) => entry.outputs.includes(file))),
      commit: async (pruned, owed) => {
        current = withPruneMark(withReachNoted(withoutItems(current, pruned), partsOf(current.drives), deps.reach), limit, owed);
        return saveState(deps.files, path, serializeSiteState(current));
      },
      indexes: async () => writeLibraryPages(deps, root, current),
    },
  ];
};

// The libraries of the Loop workspaces (`loops`), or of the team sites and the OneDrives, told apart by
// the address of the site. `gone` is the notes of the units this run deletes.
export const libraryPrunes = async (deps: TaskPruneDeps, loops: boolean, limit: string, gone: ReadonlySet<string>): Promise<ReadonlyArray<SourcePrune>> => {
  const listed = await deps.sources();
  const sites = listed.ok ? listed.value.filter((source) => source.kind === 'site' && (addressKindOf(source.webUrl ?? '') === 'loop') === loops) : [];
  const links = await linkHolders(deps, gone);
  const prunes = await Promise.all(sites.map(async (source) => libraryPrune(deps, source, limit, links)));
  return prunes.flat();
};
