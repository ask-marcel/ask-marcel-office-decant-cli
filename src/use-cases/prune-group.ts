import { parseGroupState, serializeGroupState } from '../domain/group-state.ts';
import type { GroupState } from '../domain/group-state.ts';
import { relativeTo } from '../domain/index-page.ts';
import { filesOf } from '../domain/mail-state.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import { groupUnits, withoutGroupThreads } from '../domain/prune-group.ts';
import { unusedPictures } from '../domain/prune-mail.ts';
import type { PruneUnit } from '../domain/prune-mail.ts';
import { withPruneMark, withReachNoted } from '../domain/prune-mark.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { sourceLabel } from '../domain/sync-state.ts';
import type { SourcePruneDeps } from './prune-mailbox.ts';
import { readState, rootHeld, saveState } from './prune-mailbox.ts';
import type { SourcePrune } from './prune-steps.ts';
import type { TaskPruneDeps } from './prune-tasks.ts';
import { GROUP_STATE_FILE } from './sync-group.ts';

const heldBy = (state: GroupState, root: string): ReadonlySet<string> =>
  new Set(Object.values(state.threads).flatMap((record) => [`${root}/${record.file}`, ...filesOf(record), ...record.inlineImages]));

// The pruned threads, by the ids the state keeps them by: a row names a thread by the id of its note.
const prunedThreads = (deps: SourcePruneDeps, state: GroupState, root: string, pruned: ReadonlyArray<PruneUnit>): ReadonlyArray<readonly [string, ThreadRecord]> => {
  const notes = new Set(pruned.map((unit) => unit.note));
  return Object.entries(state.threads).filter(([, record]) => notes.has(relativeTo(deps.kbRoot, `${root}/${record.file}`)));
};

// A group inbox writes no index page: its notes are found by their folders.
const groupPrune = async (deps: SourcePruneDeps, source: SyncedSource, limit: string): Promise<ReadonlyArray<SourcePrune>> => {
  const root = await rootHeld(deps, source, 'group');
  const path = `${root}/${GROUP_STATE_FILE}`;
  const loaded = await readState(deps, path, parseGroupState);
  if (loaded === undefined) return [];
  let current = loaded;
  return [
    {
      name: source.name,
      root,
      units: groupUnits(loaded, { kbRoot: deps.kbRoot, root, source: sourceLabel(source), groupId: source.id }),
      owed: loaded.pruneOwed ?? [],
      holds: (file) => heldBy(current, root).has(file),
      extra: (pruned) => {
        const gone = prunedThreads(deps, current, root, pruned);
        const ids = gone.map(([threadId]) => threadId);
        const records = gone.map(([, record]) => record);
        return unusedPictures(withoutGroupThreads(current, ids), records);
      },
      commit: async (pruned, owed) => {
        const ids = prunedThreads(deps, current, root, pruned).map(([threadId]) => threadId);
        current = withPruneMark(withReachNoted(withoutGroupThreads(current, ids), { [current.source.id]: current.since }, deps.reach), limit, owed);
        return saveState(deps.files, path, serializeGroupState(current));
      },
      indexes: async () => undefined,
    },
  ];
};

// Every group inbox of the knowledge base.
export const groupPrunes = async (deps: TaskPruneDeps, limit: string): Promise<ReadonlyArray<SourcePrune>> => {
  const listed = await deps.sources();
  const groups = listed.ok ? listed.value.filter((source) => source.kind === 'group') : [];
  return (await Promise.all(groups.map(async (source) => groupPrune(deps, source, limit)))).flat();
};
