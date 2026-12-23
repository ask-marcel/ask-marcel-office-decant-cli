import type { Change } from './change-row.ts';
import { noteOf } from './file-change.ts';
import { relativeTo } from './index-page.ts';
import type { PruneUnit } from './prune-mail.ts';
import { keepKey } from './prune-rule.ts';
import type { UnitFacts } from './prune-rule.ts';
import { ownOutputs } from './site-state.ts';
import type { DriveState, SiteState } from './site-state.ts';
import type { ManifestEntry } from './worklist.ts';

// Where a library is: the knowledge base, and the name its rows go by.
export type LibraryPlace = { readonly kbRoot: string; readonly source: string };

// The note that links to each library file, by `<drive id>:<item id>`.
export type LinkHolders = ReadonlyMap<string, string>;

// A unit that keeps links to library files: a mail thread, a thread of a group inbox, a day of a chat.
export type LinkHolder = { readonly note: string; readonly links?: Readonly<Record<string, string>> };

// The links of the units that stay: a unit this run deletes links to nothing.
export const linksOf = (holders: ReadonlyArray<LinkHolder>, gone: ReadonlySet<string>): LinkHolders =>
  new Map(holders.filter((holder) => !gone.has(holder.note)).flatMap((holder) => Object.keys(holder.links ?? {}).map((key) => [key, holder.note] as const)));

const queuedIds = (drive: DriveState): ReadonlySet<string> => new Set(drive.pending.map((work) => (work.kind === 'archive' ? work.itemId : work.item.id)));

// A file is live while a unit that stays links to it, and is aged by its last change. A file queued or
// owed another try is not settled, and a file with no time cannot be told: each of them stays. With
// links ask-marcel-office-sync cannot read, a file stays as a live one does: named only when it is old.
const factsOf = (
  drive: DriveState,
  place: LibraryPlace,
  ids: { readonly driveId: string; readonly itemId: string },
  entry: ManifestEntry,
  links: LinkHolders | undefined
): UnitFacts => {
  const key = keepKey('site', place.source, ids.itemId);
  if (queuedIds(drive).has(ids.itemId) || drive.retry[ids.itemId] !== undefined) return { key, unknown: 'state not known' };
  const modified = entry.modified ?? '';
  if (modified.length === 0) return { key };
  if (links === undefined) return { key, live: 'links not known', activity: modified };
  const holder = links.get(`${ids.driveId}:${ids.itemId}`);
  return holder === undefined ? { key, age: modified } : { key, live: `linked from ${holder}`, activity: modified };
};

// The row of a pruned file, keyed as the rows of the sync are: by the id of the item.
const rowOf = (place: LibraryPlace, itemId: string, note: string): Change => ({
  sourceKind: 'site',
  source: place.source,
  key: itemId,
  kind: 'pruned',
  what: [],
  who: 'unknown',
  path: note,
});

// Every file of every library of the site that has a note, as a unit: the files its conversion wrote
// that no other file of the library shares. A folder is never filed, so it is no unit.
export const libraryUnits = (state: SiteState, place: LibraryPlace, links: LinkHolders | undefined): ReadonlyArray<PruneUnit> =>
  Object.entries(state.drives).flatMap(([driveId, drive]) =>
    Object.entries(drive.items).flatMap(([itemId, entry]) => {
      const file = noteOf(entry.outputs);
      if (file === undefined) return [];
      const note = relativeTo(place.kbRoot, file);
      return [
        { facts: factsOf(drive, place, { driveId, itemId }, entry, links), note, files: ownOutputs(drive, itemId), row: rowOf(place, itemId, note), ageLabel: 'last change' },
      ];
    })
  );

// The state without the pruned files, found by the files they wrote.
export const withoutItems = (state: SiteState, pruned: ReadonlyArray<PruneUnit>): SiteState => {
  const gone = new Set(pruned.flatMap((unit) => unit.files));
  const drives = Object.entries(state.drives).map(([driveId, drive]) => [
    driveId,
    { ...drive, items: Object.fromEntries(Object.entries(drive.items).filter(([, entry]) => !entry.outputs.some((output) => gone.has(output)))) },
  ]);
  return { ...state, drives: Object.fromEntries(drives) };
};
