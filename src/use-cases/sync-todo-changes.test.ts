import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { emptyTodoState, serializeTodoState, withTask } from '../domain/todo-state.ts';
import type { TodoTask } from '../domain/todo-task.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import type { SourceRun } from './sync-site.ts';
import { createSyncTodo } from './sync-todo.ts';

const LIST = { id: 'list-1', name: 'Tasks' };

const STATE_PATH = 'kb/To Do/Tasks/.sync-state.json';

const NOTE = 'To Do/Tasks/undated/Book the venue.md';

const task = (over: Partial<TodoTask> = {}): TodoTask => ({
  id: 'AAMkAGI-task',
  title: 'Book the venue',
  status: 'notStarted',
  importance: 'normal',
  notes: '',
  created: '2026-08-01T09:00:00Z',
  lastModified: '2026-09-08T16:20:11Z',
  due: '',
  completed: '',
  categories: [],
  steps: [],
  links: [],
  ...over,
});

// The rows the list hands over, and the state file as it stood at each hand-over.
type Recorder = { readonly rows: Change[]; readonly stateAtRecord: Array<string | undefined>; readonly record: RecordChanges };

const recorder = (files: FilesFake, refused?: StepError): Recorder => {
  const rows: Change[] = [];
  const stateAtRecord: Array<string | undefined> = [];
  return {
    rows,
    stateAtRecord,
    record: async (changes) => {
      stateAtRecord.push(files.written.get(STATE_PATH));
      if (refused !== undefined) return err(refused);
      rows.push(...changes);
      return ok(undefined);
    },
  };
};

const sync = async (
  files: FilesFake,
  tasks: ReadonlyArray<TodoTask>,
  options: { readonly record?: RecordChanges; readonly at?: string; readonly dryRun?: boolean } = {}
): Promise<Result<SourceRun, StepError>> =>
  createSyncTodo({
    reader: createTodoReaderFake({ tasks: { [LIST.id]: tasks } }),
    files,
    clock: createClockFake(options.at ?? '2026-09-09T14:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
  })({ list: LIST, dryRun: options.dryRun ?? false, concurrency: 4, recordChanges: options.record });

// The list synced once the day before, then again with what it holds now: the rows of the second run.
const rowsAfter = async (before: ReadonlyArray<TodoTask>, now: ReadonlyArray<TodoTask>): Promise<ReadonlyArray<Change>> => {
  const files = createFilesFake();
  await sync(files, before, { at: '2026-09-08T14:00:00Z' });
  const seen = recorder(files);
  await sync(files, now, { record: seen.record });
  return seen.rows;
};

describe('the change rows of a Microsoft To Do list', () => {
  it('a task new in the list gives an added row with its id, its note and the time of its last change, and its note names the task and the list', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, [task()], { record: seen.record });

    expect(seen.rows).toEqual([{ sourceKind: 'todo', source: 'Tasks', key: 'AAMkAGI-task', kind: 'added', what: [], who: 'unknown', when: '2026-09-08T16:20:11Z', path: NOTE }]);
    expect(files.written.get(`kb/${NOTE}`)).toContain('task_id: AAMkAGI-task\nlist_id: list-1\n');
  });

  it('a task marked completed gives an updated row with status, and the path of its earlier note in the archive', async () => {
    const rows = await rowsAfter([task()], [task({ status: 'completed', completed: '2026-09-09', lastModified: '2026-09-09T08:00:00Z' })]);

    expect(rows).toEqual([
      {
        sourceKind: 'todo',
        source: 'Tasks',
        key: 'AAMkAGI-task',
        kind: 'updated',
        what: ['status'],
        who: 'unknown',
        when: '2026-09-09T08:00:00Z',
        path: NOTE,
        archivePath: `_archive/2026-09-09/${NOTE}`,
      },
    ]);
  });

  it('a task given a due day gives an updated row with due, the path it had and its earlier note in the archive', async () => {
    const rows = await rowsAfter([task()], [task({ due: '2026-09-12', lastModified: '2026-09-09T08:00:00Z' })]);

    expect(rows).toEqual([
      {
        sourceKind: 'todo',
        source: 'Tasks',
        key: 'AAMkAGI-task',
        kind: 'updated',
        what: ['due'],
        who: 'unknown',
        when: '2026-09-09T08:00:00Z',
        path: 'To Do/Tasks/2026-09-12/Book the venue.md',
        previousPath: NOTE,
        archivePath: `_archive/2026-09-09/${NOTE}`,
      },
    ]);
  });

  it('a task whose notes changed gives an updated row with content', async () => {
    const rows = await rowsAfter([task()], [task({ notes: 'Ask two places for a quote.', lastModified: '2026-09-09T08:00:00Z' })]);

    expect(rows.map((row) => [row.kind, row.what])).toEqual([['updated', ['content']]]);
  });

  it('a task gone from the list gives a removed row with the note it had and where that note went in the archive', async () => {
    const rows = await rowsAfter([task()], []);

    expect(rows).toEqual([
      { sourceKind: 'todo', source: 'Tasks', key: 'AAMkAGI-task', kind: 'removed', what: [], who: 'unknown', path: NOTE, archivePath: `_archive/2026-09-09/${NOTE}` },
    ]);
  });

  it('a run where the list did not change gives no row', async () => {
    const files = createFilesFake();
    await sync(files, [task()], { at: '2026-09-08T14:00:00Z' });
    const seen = recorder(files);

    await sync(files, [task()], { record: seen.record });

    expect(seen.stateAtRecord).toStrictEqual([]);
  });

  it('the row of a task is on disk before the state file holds the task', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, [task()], { record: seen.record });

    expect(seen.stateAtRecord).toEqual([undefined]);
    expect(files.written.get(STATE_PATH)).toContain('AAMkAGI-task');
  });

  it('a row the change file refuses stops the list before its state holds the task, so the next run gives the row again', async () => {
    const files = createFilesFake();
    const refused: StepError = { step: 'recordChanges', cause: 'write-failed', message: 'the disk is full' };

    const outcome = await sync(files, [task()], { record: recorder(files, refused).record });

    expect(outcome).toEqual({ ok: false, error: refused });
    expect(files.written.has(STATE_PATH)).toBe(false);
  });

  it('a store written before the ids gives no row on its first run, writes the ids in each note, and the run after it gives no row either', async () => {
    const before = withTask(emptyTodoState(LIST.id, LIST.name), 'AAMkAGI-task', { file: `kb/${NOTE}`, lastModified: '2026-09-08T16:20:11Z', title: 'Book the venue' });
    const files = createFilesFake({ texts: { [STATE_PATH]: serializeTodoState(before), [`kb/${NOTE}`]: '# Book the venue\n' } });
    const seen = recorder(files);

    await sync(files, [task()], { record: seen.record });
    await sync(files, [task()], { record: seen.record, at: '2026-09-10T14:00:00Z' });

    expect(seen.rows).toStrictEqual([]);
    expect(files.written.get(`kb/${NOTE}`)).toContain('task_id: AAMkAGI-task\nlist_id: list-1\n');
  });

  it('a dry run gives no row', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, [task()], { record: seen.record, dryRun: true });

    expect(seen.stateAtRecord).toStrictEqual([]);
  });
});

// A version before this one could read a due day one day early. The task did not change at the source,
// so its time of change is the same, and the note is only put right.
describe('a due day that an earlier run read wrong', () => {
  const WRONG = 'To Do/Tasks/2026-12-23/Book the venue.md';
  const RIGHT = 'To Do/Tasks/2026-12-24/Book the venue.md';

  it('is put right by the next run: the note moves to its day, and its row is a move, not a new due day', async () => {
    const files = createFilesFake();
    await sync(files, [task({ due: '2026-12-23' })], { at: '2026-09-08T14:00:00Z' });
    const seen = recorder(files);

    await sync(files, [task({ due: '2026-12-24' })], { record: seen.record });
    await sync(files, [task({ due: '2026-12-24' })], { record: seen.record, at: '2026-09-10T14:00:00Z' });

    expect(files.written.get(`kb/${RIGHT}`)).toContain('due: "2026-12-24"\n');
    expect(seen.rows).toEqual([
      {
        sourceKind: 'todo',
        source: 'Tasks',
        key: 'AAMkAGI-task',
        kind: 'moved',
        what: [],
        who: 'unknown',
        when: '2026-09-08T16:20:11Z',
        path: RIGHT,
        previousPath: WRONG,
        archivePath: `_archive/2026-09-09/${WRONG}`,
      },
    ]);
  });

  it('of a completion is put right in the note, with no row', async () => {
    const files = createFilesFake();
    await sync(files, [task({ status: 'completed', completed: '2026-12-23' })], { at: '2026-09-08T14:00:00Z' });
    const seen = recorder(files);

    await sync(files, [task({ status: 'completed', completed: '2026-12-24' })], { record: seen.record });

    expect(files.written.get(`kb/${NOTE}`)).toContain('completed: "2026-12-24"\n');
    expect(seen.rows).toStrictEqual([]);
  });

  it('of a completion stays owed when the note cannot be written, and the run after puts it right', async () => {
    const done = { status: 'completed', completed: '2026-12-23' };
    const first = createFilesFake();
    await sync(first, [task(done)], { at: '2026-09-08T14:00:00Z' });
    const held = { [STATE_PATH]: first.written.get(STATE_PATH) ?? '', [`kb/${NOTE}`]: first.written.get(`kb/${NOTE}`) ?? '' };
    const stuck = createFilesFake({ texts: held, failWritesMatching: 'Book the venue' });
    await sync(stuck, [task({ ...done, completed: '2026-12-24' })]);
    const free = createFilesFake({ texts: { ...held, [STATE_PATH]: stuck.written.get(STATE_PATH) ?? '' } });

    await sync(free, [task({ ...done, completed: '2026-12-24' })], { at: '2026-09-10T14:00:00Z' });

    expect(free.written.get(`kb/${NOTE}`)).toContain('completed: "2026-12-24"\n');
  });
});

describe('a correction of many done tasks', () => {
  it('that is killed on its way does not write again what it had put right', async () => {
    const completed = (day: string): ReadonlyArray<TodoTask> => ['a', 'b', 'c', 'd', 'e'].map((id) => task({ id, title: `Task ${id}`, status: 'completed', completed: day }));
    const files = createFilesFake();
    await sync(files, completed('2026-12-23'), { at: '2026-09-08T14:00:00Z' });
    const states: string[] = [];
    const watched: FilesFake = {
      ...files,
      writeText: async (path, text) => {
        if (path === STATE_PATH) states.push(text);
        return files.writeText(path, text);
      },
    };
    await sync(watched, completed('2026-12-24'));
    // The state after the first window of four is all that a killed run leaves.
    const resumed = createFilesFake({ texts: { ...Object.fromEntries(files.written), [STATE_PATH]: states[0] ?? '' } });

    await sync(resumed, completed('2026-12-24'), { at: '2026-09-10T14:00:00Z' });

    expect(resumed.moves.map((move) => move.from)).toEqual(['kb/To Do/Tasks/undated/Task e.md']);
  });
});
