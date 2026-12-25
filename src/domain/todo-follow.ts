import { sameIgnoringCase } from './kb-path.ts';
import type { SyncedSource } from './sync-state.ts';
import { todoRootName } from './todo-state.ts';

type Listed = { readonly id: string; readonly name: string };

// A source of the store for an update. `gone` marks a To Do list that the listing no longer holds.
export type HeldSource = SyncedSource & { readonly gone?: true };

export type FollowedLists = { readonly held: ReadonlyArray<HeldSource>; readonly clashing: ReadonlyArray<Listed> };

const sameFolder = (left: Listed, right: Listed): boolean => sameIgnoringCase(todoRootName(left.name), todoRootName(right.name));

const newSource = (list: Listed): HeldSource => ({ kind: 'todo', id: list.id, name: list.name, lastRun: '', fileCount: 0 });

// The sources an update takes when it takes every To Do list: those of the store, and each list that To
// Do has and the store does not. A list of the store keeps the name it was stored under, so a new name
// makes no second copy. A list made again under the name of one that is gone takes its folder. A list
// whose name another list has is `clashing`: it needs a folder of its own, since each would put the notes of the other aside.
export const followTodoLists = (held: ReadonlyArray<SyncedSource>, listed: ReadonlyArray<Listed>): FollowedLists => {
  const stored = new Set(held.filter((source) => source.kind === 'todo').map((source) => source.id));
  const live = new Set(listed.map((list) => list.id));
  const fresh = listed.filter((list) => !stored.has(list.id));
  const marked = held.map((source): HeldSource => (source.kind === 'todo' && !live.has(source.id) ? { ...source, gone: true } : source));
  const kept = marked.filter((source) => source.gone !== true || !fresh.some((list) => sameFolder(list, source)));
  const added: HeldSource[] = [];
  const clashing: Listed[] = [];
  for (const list of fresh) {
    const taken = [...kept, ...added].some((source) => source.kind === 'todo' && sameFolder(source, list));
    if (taken) clashing.push(list);
    else added.push(newSource(list));
  }
  return { held: [...kept, ...added], clashing };
};
