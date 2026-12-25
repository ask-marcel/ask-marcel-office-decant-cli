import { parseNotebookState, serializeNotebookState } from '../domain/notebook-state.ts';
import { withPruneMark } from '../domain/prune-mark.ts';
import { notebookUnits, withoutPages } from '../domain/prune-notebook.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import type { SourcePruneDeps } from './prune-mailbox.ts';
import { readState, rootHeld, saveState } from './prune-mailbox.ts';
import type { SourcePrune } from './prune-steps.ts';
import type { TaskPruneDeps } from './prune-tasks.ts';
import { NOTEBOOK_STATE_FILE } from './sync-notebook.ts';

// A notebook writes no index page: its pages are found by their sections.
const notebookPrune = async (deps: SourcePruneDeps, source: SyncedSource, limit: string): Promise<ReadonlyArray<SourcePrune>> => {
  const root = await rootHeld(deps, source, 'notebook');
  const path = `${root}/${NOTEBOOK_STATE_FILE}`;
  const loaded = await readState(deps, path, parseNotebookState);
  if (loaded === undefined) return [];
  let current = loaded;
  return [
    {
      name: source.name,
      root,
      units: notebookUnits(loaded, { kbRoot: deps.kbRoot, source: source.name }),
      owed: loaded.pruneOwed ?? [],
      holds: (file) => Object.values(current.pages).some((record) => record.file === file),
      commit: async (pruned, owed) => {
        current = withPruneMark(withoutPages(current, pruned), limit, owed);
        return saveState(deps.files, path, serializeNotebookState(current));
      },
      indexes: async () => undefined,
    },
  ];
};

// Every notebook of the knowledge base.
export const notebookPrunes = async (deps: TaskPruneDeps, limit: string): Promise<ReadonlyArray<SourcePrune>> => {
  const listed = await deps.sources();
  const notebooks = listed.ok ? listed.value.filter((source) => source.kind === 'notebook') : [];
  return (await Promise.all(notebooks.map(async (source) => notebookPrune(deps, source, limit)))).flat();
};
