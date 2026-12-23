import { describe, expect, it } from 'bun:test';
import { emptyTodoState, parseTodoState, planTaskFiles, serializeTodoState, taskMarks, todoRootName, todoWorklist, withTask, withoutTask } from './todo-state.ts';
import type { TodoState } from './todo-state.ts';
import type { TodoTask } from './todo-task.ts';

const task = (id: string, lastModified: string): TodoTask => ({
  id,
  title: id,
  status: 'notStarted',
  importance: 'normal',
  notes: '',
  created: '',
  lastModified,
  due: '',
  completed: '',
  categories: [],
  steps: [],
  links: [],
});

const ROOT = 'kb/To Do/Tasks';

// Two tasks with no due day, each written where this layout files it, with the ids in their notes.
const seeded = (): ReturnType<typeof emptyTodoState> =>
  withTask(
    withTask(emptyTodoState('list-1', 'Tasks'), 'a', {
      file: 'kb/To Do/Tasks/undated/a.md',
      lastModified: '2026-09-01T09:00:00Z',
      title: 'a',
      marks: taskMarks(task('a', '2026-09-01T09:00:00Z')),
    }),
    'b',
    { file: 'kb/To Do/Tasks/undated/b.md', lastModified: '2026-09-02T09:00:00Z', title: 'b', marks: taskMarks(task('b', '2026-09-02T09:00:00Z')) }
  );

describe('what a To Do list run remembers between runs', () => {
  it('a list is shelved under the same heading the picker offered it under', () => {
    expect(String(todoRootName('Flagged Emails'))).toBe('To Do/Flagged Emails');
  });

  it('an empty state names the list it belongs to and holds no tasks yet', () => {
    expect(emptyTodoState('list-1', 'Tasks')).toEqual({ version: 1, source: { kind: 'todo', id: 'list-1', name: 'Tasks' }, lastRun: '', tasks: {} });
  });

  it('a task recorded once is found again by its id, with the file it wrote', () => {
    expect(seeded().tasks['a']).toEqual({
      file: 'kb/To Do/Tasks/undated/a.md',
      lastModified: '2026-09-01T09:00:00Z',
      title: 'a',
      marks: taskMarks(task('a', '2026-09-01T09:00:00Z')),
    });
  });

  it('a task forgotten leaves the rest of the ledger where it was', () => {
    expect(Object.keys(withoutTask(seeded(), 'a').tasks)).toEqual(['b']);
  });

  it('a state written and read back is the state that was written', () => {
    const written = serializeTodoState(seeded());

    expect(parseTodoState(JSON.parse(written))).toEqual({ ok: true, value: seeded() });
  });

  it('a state written by another version is refused rather than half understood', () => {
    expect(parseTodoState({ version: 99, source: { kind: 'todo', id: 'list-1', name: 'Tasks' } })).toEqual({
      ok: false,
      error: { kind: 'malformed', message: 'state is version 99, not 1' },
    });
  });

  it('a state that names the list but nothing else reads back as blanks, never as holes something later reads', () => {
    const parsed = parseTodoState({ version: 1, source: { kind: 'todo' }, tasks: { a: { file: 'kb/To Do/Tasks/2026-09-01/a.md' }, b: 'not a record' } });

    expect(parsed).toEqual({
      ok: true,
      value: {
        version: 1,
        source: { kind: 'todo', id: '', name: '' },
        lastRun: '',
        tasks: { a: { file: 'kb/To Do/Tasks/2026-09-01/a.md', lastModified: '', title: '' } },
      },
    });
  });

  it('a tasks block that is not an object at all reads as no tasks, rather than ending the run', () => {
    const parsed = parseTodoState({ version: 1, source: { kind: 'todo', id: 'list-1', name: 'Tasks' }, tasks: 'not an object' });

    expect(parsed.ok && Object.keys(parsed.value.tasks)).toHaveLength(0);
  });

  it('a state belonging to another kind of source is refused, so a mailbox is never read as a task list', () => {
    expect(parseTodoState({ version: 1, source: { kind: 'mailbox', id: 'me', name: 'Mailbox' } })).toEqual({
      ok: false,
      error: { kind: 'malformed', message: 'state is not a To Do list' },
    });
    expect(parseTodoState('not an object')).toEqual({ ok: false, error: { kind: 'malformed', message: 'state is not an object' } });
  });
});

describe('deciding what a To Do run owes', () => {
  it('a task the ledger has never seen is written, and one whose source has not changed since is left alone', () => {
    const work = todoWorklist(ROOT, seeded(), [task('a', '2026-09-01T09:00:00Z'), task('c', '2026-09-03T09:00:00Z'), task('b', '2026-09-02T09:00:00Z')]);

    expect(work.write.map((entry) => entry.task.id)).toEqual(['c']);
    expect(work.archive).toHaveLength(0);
  });

  it('a task edited since it was written is written again', () => {
    const work = todoWorklist(ROOT, seeded(), [task('a', '2026-09-05T11:00:00Z'), task('b', '2026-09-02T09:00:00Z')]);

    expect(work.write.map((entry) => entry.task.id)).toEqual(['a']);
  });

  it('a task whose file is not where it belongs is written again where it belongs, though it did not change', () => {
    const work = todoWorklist(ROOT, seeded(), [{ ...task('a', '2026-09-01T09:00:00Z'), due: '2026-10-15' }, task('b', '2026-09-02T09:00:00Z')]);

    expect(work.write).toEqual([{ task: { ...task('a', '2026-09-01T09:00:00Z'), due: '2026-10-15' }, file: 'kb/To Do/Tasks/2026-10-15/a.md' }]);
  });

  it('what is written goes oldest first, so a run that stops leaves a prefix of the list rather than a scattering of it', () => {
    const work = todoWorklist(ROOT, emptyTodoState('list-1', 'Tasks'), [task('c', '2026-09-03T09:00:00Z'), task('a', '2026-09-01T09:00:00Z'), task('b', '2026-09-02T09:00:00Z')]);

    expect(work.write.map((entry) => entry.task.id)).toEqual(['a', 'b', 'c']);
  });

  it('a task the list no longer holds is put aside, named by the file it left behind', () => {
    const work = todoWorklist(ROOT, seeded(), [task('a', '2026-09-01T09:00:00Z')]);

    expect(work.archive).toEqual([
      { id: 'b', record: { file: 'kb/To Do/Tasks/undated/b.md', lastModified: '2026-09-02T09:00:00Z', title: 'b', marks: taskMarks(task('b', '2026-09-02T09:00:00Z')) } },
    ]);
  });
});

describe('deciding where each task about to be written goes', () => {
  it('a task is filed under the day it is due, not the day it last changed, under a name a filesystem accepts', () => {
    const due = { ...task('a', '2026-09-08T16:20:11Z'), due: '2026-10-15' };

    expect(planTaskFiles('kb/To Do/Tasks', [due], emptyTodoState('list-1', 'Tasks'))).toEqual([{ task: due, file: 'kb/To Do/Tasks/2026-10-15/a.md' }]);
  });

  it('a task with no due day is filed under undated/, rather than at the list root', () => {
    expect(planTaskFiles('kb/To Do/Tasks', [task('a', '2026-09-08T16:20:11Z')], emptyTodoState('list-1', 'Tasks'))[0]?.file).toBe('kb/To Do/Tasks/undated/a.md');
  });

  // A title can be a whole sentence of 200 characters. Three such tasks were never written, because
  // their paths grew past what Windows accepts. The heading inside the note keeps the whole title.
  it('a task with a long title is filed under its first words, at most 80 characters, ending on a whole word', () => {
    const story = {
      ...task('a', '2026-09-08T16:20:11Z'),
      title: 'Write the note about the team in Lyon that does something by hand that can be automated and fixed, and put it in the decision for the board',
    };
    const oneWord = { ...task('b', '2026-09-08T16:20:11Z'), title: 'x'.repeat(100) };

    const files = planTaskFiles('kb/To Do/Tasks', [story, oneWord], emptyTodoState('list-1', 'Tasks')).map((planned) => planned.file);

    expect(files).toEqual([
      'kb/To Do/Tasks/undated/Write the note about the team in Lyon that does something by hand that can be.md',
      `kb/To Do/Tasks/undated/${'x'.repeat(80)}.md`,
    ]);
  });

  it('two tasks sharing a title and a due day take different files, so neither is written over the other', () => {
    const twins = [
      { ...task('one', '2026-09-08T16:20:11Z'), title: 'Follow up', due: '2026-09-08' },
      { ...task('two', '2026-09-08T16:20:11Z'), title: 'Follow up', due: '2026-09-08' },
    ];

    const files = planTaskFiles('kb/To Do/Tasks', twins, emptyTodoState('list-1', 'Tasks')).map((planned) => planned.file);

    expect(files[0]).toBe('kb/To Do/Tasks/2026-09-08/Follow up.md');
    expect(files[1]).not.toBe(files[0]);
    expect(files[1]).toContain('Follow up-');
  });

  it('a path a task nobody is rewriting already holds on disk is not handed to a second task', () => {
    const held = withTask(emptyTodoState('list-1', 'Tasks'), 'sitting-there', {
      file: 'kb/To Do/Tasks/2026-09-08/Follow up.md',
      lastModified: '2026-09-08T16:20:11Z',
      title: 'Follow up',
    });
    const arriving = [{ ...task('newcomer', '2026-09-08T16:20:11Z'), title: 'Follow up', due: '2026-09-08' }];

    expect(planTaskFiles('kb/To Do/Tasks', arriving, held)[0]?.file).not.toBe('kb/To Do/Tasks/2026-09-08/Follow up.md');
  });

  it('a task keeps its own plain path when the only thing holding it is the copy this run is replacing', () => {
    const held = withTask(emptyTodoState('list-1', 'Tasks'), 'a', { file: 'kb/To Do/Tasks/2026-09-08/a.md', lastModified: '2026-09-01T09:00:00Z', title: 'a' });

    expect(planTaskFiles('kb/To Do/Tasks', [{ ...task('a', '2026-09-08T16:20:11Z'), due: '2026-09-08' }], held)[0]?.file).toBe('kb/To Do/Tasks/2026-09-08/a.md');
  });
});

describe('a task whose completion day was read wrong before', () => {
  const done = { ...task('a', '2026-09-01T09:00:00Z'), status: 'completed', completed: '2026-12-24' };

  const heldWith = (completed: string | undefined): TodoState => {
    const file = planTaskFiles(ROOT, [done], emptyTodoState('list-1', 'Tasks'))[0]?.file ?? '';
    const state = withTask(emptyTodoState('list-1', 'Tasks'), 'a', { file, lastModified: done.lastModified, title: done.title, marks: taskMarks(done) });
    return completed === undefined ? state : { ...state, ages: { a: { completed } } };
  };

  it('is written again when the day kept for it is another one, and left alone when it is the same or when none is kept', () => {
    const written = (state: TodoState): number => todoWorklist(ROOT, state, [done]).write.length;

    expect([written(heldWith('2026-12-23')), written(heldWith('2026-12-24')), written(heldWith(undefined))]).toEqual([1, 0, 0]);
  });
});
