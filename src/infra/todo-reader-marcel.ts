import { parseTodoTask } from '../domain/todo-task.ts';
import type { TodoList, TodoReader } from '../use-cases/ports/todo-reader.ts';
import type { MarcelCall } from './drive-reader-marcel.ts';
import { everyEntry } from './every-page.ts';
import { readString } from './mail-reader-marcel.ts';

// The steps and the linked resources are navigation properties, so a listing that does not ask for
// them answers with a task carrying neither. Asked for here, in the one request that fetches the
// task, rather than in a second request per task.
const EXPANDED = 'checklistItems,linkedResources';

// An ordinary collection rather than a delta, so a page hint is safe: a page smaller than asked for
// still answers with a cursor, which is followed. A hundred keeps each response small
// while cutting the round trips a long list would otherwise cost.
const PAGE_SIZE = '100';

// A person has a handful of lists, so one page is the rule; a longer listing is followed to its end, since
// a list on a later page would read as one that is gone.
const LISTS_PAGE_SIZE = '200';

// A list Graph named with nothing is still a list worth offering, so it goes under its own id rather
// than under a blank the operator could not tell from another blank.
const listOfEntry = (entry: unknown): TodoList | undefined => {
  const id = readString(entry, 'id');
  return id === undefined ? undefined : { id, name: readString(entry, 'displayName') ?? id };
};

// `zone` is the one the run counts its days in, which a due day Graph gives in UTC is read in.
export const createTodoReaderFromCall = (call: MarcelCall, zone?: string): TodoReader => ({
  taskLists: () => everyEntry(call, { name: 'list-todo-task-lists', params: { top: LISTS_PAGE_SIZE } }, listOfEntry),
  // Read whole every run, and only once it is whole is it handed back: half a list looks exactly like a
  // list whose other half was deleted, and the sweep would put those tasks aside.
  tasks: (listId) =>
    everyEntry(call, { name: 'list-todo-tasks', params: { todoTaskListId: listId, top: PAGE_SIZE, expand: EXPANDED }, innerRefusal: 'entry' }, (entry) =>
      parseTodoTask(entry, zone)
    ),
});
