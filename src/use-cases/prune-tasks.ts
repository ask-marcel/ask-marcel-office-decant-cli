import { relativeTo } from '../domain/index-page.ts';
import { INDEX_FILE } from '../domain/index-page.ts';
import { boardWithout } from '../domain/plan-document.ts';
import { parsePlanState, planRootName, serializePlanState } from '../domain/plan-state.ts';
import type { PlanState } from '../domain/plan-state.ts';
import type { PruneUnit } from '../domain/prune-mail.ts';
import { withPruneMark, withoutAge } from '../domain/prune-mark.ts';
import { planUnits, todoUnits, withoutLinesTo } from '../domain/prune-tasks.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { parseTodoState, serializeTodoState } from '../domain/todo-state.ts';
import type { TodoState } from '../domain/todo-state.ts';
import type { ListSyncedSources } from './list-synced-sources.ts';
import type { SourcePruneDeps } from './prune-mailbox.ts';
import { readState, saveState } from './prune-mailbox.ts';
import type { SourcePrune } from './prune-steps.ts';
import { BOARD_FILE, PLAN_STATE_FILE } from './sync-plan.ts';
import { TODO_STATE_FILE, todoRoot } from './sync-todo.ts';

export type TaskPruneDeps = SourcePruneDeps & { readonly sources: ListSyncedSources };

type Kind = {
  readonly rootOf: (deps: SourcePruneDeps, source: SyncedSource) => string;
  readonly stateFile: string;
  readonly page: string;
  // The page without the lines that link to these files, relative to its folder.
  readonly without: (page: string, links: ReadonlyArray<string>) => string;
};

// The page that lists the notes of a source, without the lines of the pruned ones. Prune makes no
// Graph call, and these pages are drawn from what Graph says, so the lines go and the rest stays.
const pageWithout = async (deps: SourcePruneDeps, root: string, { page, without }: Kind, pruned: ReadonlyArray<PruneUnit>): Promise<void> => {
  const path = `${root}/${page}`;
  const text = await deps.files.readText(path);
  if (!text.ok) return;
  const kept = without(
    text.value,
    pruned.flatMap((unit) => unit.files.map((file) => relativeTo(root, file)))
  );
  if (kept === text.value) return;
  const written = await deps.files.writeText(path, kept);
  if (!written.ok) deps.logger.warn('index.failed', { path, cause: written.error.kind });
};

const withoutTasks = <S extends TodoState | PlanState>(state: S, pruned: ReadonlyArray<PruneUnit>): S =>
  pruned.reduce((carried, unit) => withoutAge({ ...carried, tasks: Object.fromEntries(Object.entries(carried.tasks).filter(([id]) => id !== unit.row.key)) }, unit.row.key), state);

const TODO: Kind = { rootOf: (deps, source) => todoRoot(deps.kbRoot, source.name), stateFile: TODO_STATE_FILE, page: INDEX_FILE, without: withoutLinesTo };
const PLAN: Kind = { rootOf: (deps, source) => `${deps.kbRoot}/${planRootName(source.name)}`, stateFile: PLAN_STATE_FILE, page: BOARD_FILE, without: boardWithout };

const todoPrune = async (deps: SourcePruneDeps, source: SyncedSource, limit: string): Promise<ReadonlyArray<SourcePrune>> => {
  const root = TODO.rootOf(deps, source);
  const path = `${root}/${TODO.stateFile}`;
  const loaded = await readState(deps, path, parseTodoState);
  if (loaded === undefined) return [];
  let current = loaded;
  return [
    {
      name: source.name,
      root,
      units: todoUnits({ sourceKind: 'todo', source: source.name, kbRoot: deps.kbRoot }, loaded.tasks, loaded.ages, loaded.retry),
      owed: loaded.pruneOwed ?? [],
      holds: (file) => Object.values(current.tasks).some((record) => record.file === file),
      commit: async (pruned, owed) => {
        current = withPruneMark(withoutTasks(current, pruned), limit, owed);
        return saveState(deps.files, path, serializeTodoState(current));
      },
      indexes: async (pruned) => pageWithout(deps, root, TODO, pruned),
    },
  ];
};

const planPrune = async (deps: SourcePruneDeps, source: SyncedSource, limit: string): Promise<ReadonlyArray<SourcePrune>> => {
  const root = PLAN.rootOf(deps, source);
  const path = `${root}/${PLAN.stateFile}`;
  const loaded = await readState(deps, path, parsePlanState);
  if (loaded === undefined) return [];
  let current = loaded;
  return [
    {
      name: source.name,
      root,
      units: planUnits({ sourceKind: 'plan', source: source.name, kbRoot: deps.kbRoot }, loaded.tasks, loaded.ages, loaded.retry),
      owed: loaded.pruneOwed ?? [],
      holds: (file) => Object.values(current.tasks).some((record) => record.file === file),
      commit: async (pruned, owed) => {
        current = withPruneMark(withoutTasks(current, pruned), limit, owed);
        return saveState(deps.files, path, serializePlanState(current));
      },
      indexes: async (pruned) => pageWithout(deps, root, PLAN, pruned),
    },
  ];
};

const sourcesOf = async (deps: TaskPruneDeps, kind: 'todo' | 'plan'): Promise<ReadonlyArray<SyncedSource>> => {
  const listed = await deps.sources();
  return listed.ok ? listed.value.filter((source) => source.kind === kind) : [];
};

// Every To Do list of the knowledge base.
export const todoPrunes = async (deps: TaskPruneDeps, limit: string): Promise<ReadonlyArray<SourcePrune>> =>
  (await Promise.all((await sourcesOf(deps, 'todo')).map(async (source) => todoPrune(deps, source, limit)))).flat();

// Every Planner plan of the knowledge base.
export const planPrunes = async (deps: TaskPruneDeps, limit: string): Promise<ReadonlyArray<SourcePrune>> =>
  (await Promise.all((await sourcesOf(deps, 'plan')).map(async (source) => planPrune(deps, source, limit)))).flat();
