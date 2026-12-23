import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import { parseTodoTask } from '../domain/todo-task.ts';
import type { TodoTask } from '../domain/todo-task.ts';
import { canonicalCursor } from '../domain/utilities/graph-cursor.ts';
import type { TodoList, TodoReader, TodoReaderError } from '../use-cases/ports/todo-reader.ts';
import type { MarcelCall } from './drive-reader-marcel.ts';
import { listOf, readString } from './mail-reader-marcel.ts';

// The steps and the linked resources are navigation properties, so a listing that does not ask for
// them answers with a task carrying neither. Asked for here, in the one request that fetches the
// task, rather than in a second request per task.
const EXPANDED = 'checklistItems,linkedResources';

// An ordinary collection rather than a delta, so a page hint is safe: a page smaller than asked for
// still answers with a cursor, and the loop below follows it. A hundred keeps each response small
// while cutting the round trips a long list would otherwise cost.
const PAGE_SIZE = '100';

// A person has a handful of lists, so one page is the rule; a longer listing is followed to its end, since
// a list on a later page would read as one that is gone.
const LISTS_PAGE_SIZE = '200';

const listsOf = (raw: unknown): ReadonlyArray<TodoList> =>
  listOf(raw).flatMap((entry: unknown) => {
    const id = readString(entry, 'id');
    // A list Graph named with nothing is still a list worth offering, so it goes under its own id
    // rather than under a blank the operator could not tell from another blank.
    return id === undefined ? [] : [{ id, name: readString(entry, 'displayName') ?? id }];
  });

const tasksOf = (raw: unknown, zone: string | undefined): ReadonlyArray<TodoTask> =>
  listOf(raw).flatMap((entry: unknown) => {
    const task = parseTodoTask(entry, zone);
    return task === undefined ? [] : [task];
  });

// `zone` is the one the run counts its days in, which a due day Graph gives in UTC is read in.
export const createTodoReaderFromCall = (call: MarcelCall, zone?: string): TodoReader => {
  // Read whole every run, and only once it is whole is it handed back: half a list looks exactly
  // like a list whose other half was deleted, and the sweep would put those tasks aside.
  // The `seen` set is the guard the mail sweep keeps for the same reason: a cursor that points at
  // itself would otherwise page forever.
  const whole = async <T>(first: string, asked: Record<string, string>, itemsOf: (raw: unknown) => ReadonlyArray<T>): Promise<Result<ReadonlyArray<T>, TodoReaderError>> => {
    const found: T[] = [];
    const seen = new Set<string>();
    let params: Record<string, string> | undefined = asked;
    let name = first;
    while (params !== undefined) {
      const raw = await call(name, params);
      if (!raw.ok) return raw;
      found.push(...itemsOf(raw.value));
      const next = canonicalCursor(readString(raw.value, '@odata.nextLink'));
      params = next === undefined || seen.has(next) ? undefined : { url: next };
      if (next !== undefined) seen.add(next);
      name = 'next-page';
    }
    return ok(found);
  };

  return {
    taskLists: () => whole('list-todo-task-lists', { top: LISTS_PAGE_SIZE }, listsOf),
    tasks: (listId) => whole('list-todo-tasks', { todoTaskListId: listId, top: PAGE_SIZE, expand: EXPANDED }, (raw) => tasksOf(raw, zone)),
  };
};
