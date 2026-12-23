import { describe, expect, it } from 'bun:test';
import { SETTINGS_FILE } from '../domain/sync-window.ts';
import type { TodoTask } from '../domain/todo-task.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createListReaderFake } from '../test-helpers/list-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createPeopleReaderFake } from '../test-helpers/people-reader-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { PromptFake } from '../test-helpers/prompt-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import type { TodoList, TodoReader, TodoReaderError } from '../use-cases/ports/todo-reader.ts';
import { err, ok } from '../domain/result.ts';
import type { SourceRun } from '../use-cases/sync-site.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

// A set-up run takes every To Do list, and a list that its owner makes later is one of them. The whole
// wiring runs here, since what a run keeps for the next one is the point.
const RUN = { command: 'sync' as const, driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false };
const UPDATE = { ...RUN, command: 'update' as const };
const SETTINGS = `kb/${SETTINGS_FILE}`;

const TASKS: TodoList = { id: 'list-1', name: 'Tasks' };
const TRIP: TodoList = { id: 'list-2', name: 'Trip' };

const task = (id: string, title: string): TodoTask => ({
  id,
  title,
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
});

const NOT_FOUND: TodoReaderError = { kind: 'permanent', status: 404, message: 'ErrorItemNotFound' };

// One task in each list, named after it; a list that To Do does not hold answers as Graph does.
const readerOf = (lists: ReadonlyArray<TodoList>, over: Partial<TodoReader> = {}): TodoReader => ({
  taskLists: async () => ok(lists),
  tasks: async (id) => {
    const list = lists.find((one) => one.id === id);
    return list === undefined ? err(NOT_FOUND) : ok([task(`task-${id}`, `First of ${list.name}`)]);
  },
  ...over,
});

const NOTE = { tasks: 'kb/To Do/Tasks/undated/First of Tasks.md', trip: 'kb/To Do/Trip/undated/First of Trip.md' };

type Ran = { readonly ok: boolean; readonly cause?: string; readonly runs: ReadonlyArray<SourceRun>; readonly prompt: PromptFake };

const runs = async (files: FilesFake, todo: TodoReader, input: Partial<RunSyncInput>, answers: ReadonlyArray<string> = []): Promise<Ran> => {
  const prompt = createPromptFake(answers);
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files,
    prompt,
    logger: createLoggerFake(),
    reader: createDriveReaderFake(),
    mail: createMailReaderFake(),
    group: createGroupReaderFake(),
    todo,
    team: createTeamReaderFake(),
    people: createPeopleReaderFake(),
    calendar: createCalendarReaderFake(),
    chat: createChatReaderFake(),
    notebook: createNotebookReaderFake(),
    list: createListReaderFake(),
    plan: createPlanReaderFake(),
    clock: createClockFake(),
  });
  const done = await deps.runSync({ ...RUN, ...input });
  return done.ok ? { ok: true, runs: done.value, prompt } : { ok: false, cause: done.error.cause, runs: done.error.ran ?? [], prompt };
};

const empty = (): FilesFake => createFilesFake({ directories: { kb: [] } });

// The fake lists the folders it was seeded with, so the store of one run is the seed of the next.
const next = (files: FilesFake): FilesFake => {
  const texts = Object.fromEntries(files.written);
  const under = (folder: string): ReadonlyArray<string> => [
    ...new Set(
      Object.keys(texts)
        .filter((path) => path.startsWith(`${folder}/`))
        .map((path) => path.slice(folder.length + 1).split('/'))
        .filter((parts) => parts.length > 1)
        .map((parts) => parts[0] ?? '')
    ),
  ];
  return createFilesFake({ texts, directories: { kb: under('kb'), 'kb/To Do': under('kb/To Do') } });
};

describe('every To Do list, also the one made later', () => {
  it('a list made after a run that took them all is in the next update, which names no list', async () => {
    const files = empty();
    await runs(files, readerOf([TASKS]), { every: ['todo'], since: 'all' });
    const later = next(files);

    const ran = await runs(later, readerOf([TASKS, TRIP]), UPDATE);

    expect(ran.runs.map((run) => run.source)).toEqual(['Tasks', 'Trip']);
    expect(later.written.get(NOTE.trip)).toContain('# First of Trip');
  });

  it('the choice is kept beside the reach and the zone, once, and a later reach, zone or run leaves it there', async () => {
    const files = empty();
    await runs(files, readerOf([TASKS]), { every: ['todo'], since: 'all' });
    expect(JSON.parse(files.written.get(SETTINGS) ?? '')).toEqual({ since: 'all', timezone: 'UTC', todoLists: 'all' });

    const later = next(files);
    await runs(later, readerOf([TASKS]), { every: ['todo'] });
    expect(later.writeLog).not.toContain(SETTINGS);

    await runs(later, readerOf([TASKS]), { ...UPDATE, sinceDays: 7 });
    expect(JSON.parse(later.written.get(SETTINGS) ?? '')).toEqual({ sinceDays: 7, timezone: 'UTC', todoLists: 'all' });
  });

  it('a run that names no reach keeps the choice too, and the update after it still runs', async () => {
    const files = empty();
    await runs(files, readerOf([TASKS]), { every: ['todo'] });
    const later = next(files);

    const ran = await runs(later, readerOf([TASKS, TRIP]), UPDATE);

    expect([ran.ok, ran.runs.map((run) => run.source)]).toEqual([true, ['Tasks', 'Trip']]);
  });

  it('a store made before the choice was kept takes it from an update that names every list', async () => {
    const files = empty();
    await runs(files, readerOf([TASKS]), { todoListId: 'Tasks', since: 'all' });
    const later = next(files);

    const named = await runs(later, readerOf([TASKS, TRIP]), { ...UPDATE, every: ['todo'] });

    expect(named.runs.map((run) => run.source)).toEqual(['Tasks', 'Trip']);
    expect(JSON.parse(later.written.get(SETTINGS) ?? '')).toMatchObject({ todoLists: 'all' });
  });

  it('a dry run of an update that names every list counts the new list, and keeps nothing', async () => {
    const files = empty();
    await runs(files, readerOf([TASKS]), { todoListId: 'Tasks', since: 'all' });
    const later = next(files);

    const ran = await runs(later, readerOf([TASKS, TRIP]), { ...UPDATE, every: ['todo'], dryRun: true });

    expect(ran.runs.map((run) => [run.source, run.summary.queued])).toEqual([
      ['Tasks', 0],
      ['Trip', 1],
    ]);
    expect(later.written.get(SETTINGS)).not.toContain('todoLists');
  });

  it('the picker keeps the choice when its answer is all', async () => {
    const files = empty();

    await runs(files, readerOf([TASKS]), { since: 'all' }, ['all']);

    expect(JSON.parse(files.written.get(SETTINGS) ?? '')).toMatchObject({ todoLists: 'all' });
  });

  it('a store that took one list stays with that list', async () => {
    const files = empty();
    await runs(files, readerOf([TASKS, TRIP]), { todoListId: 'Tasks', since: 'all' });

    const ran = await runs(next(files), readerOf([TASKS, TRIP]), UPDATE);

    expect(ran.runs.map((run) => run.source)).toEqual(['Tasks']);
  });

  it('a dry run keeps no choice, and an update that leaves To Do out asks for no list', async () => {
    const files = empty();
    await runs(files, readerOf([TASKS]), { every: ['todo'], dryRun: true });
    expect(files.written.has(SETTINGS)).toBe(false);

    await runs(files, readerOf([TASKS]), { every: ['todo'], since: 'all' });
    let asked = 0;
    const counting = readerOf([TASKS, TRIP], {
      taskLists: async () => {
        asked += 1;
        return ok([TASKS, TRIP]);
      },
    });
    const ran = await runs(next(files), counting, { ...UPDATE, scope: { skip: ['todo'] } });

    expect([asked, ran.runs]).toEqual([0, []]);
  });

  it('settings that cannot be read are never written over', async () => {
    const files = createFilesFake({ directories: { kb: [] }, failReadWith: { kind: 'read-failed', path: SETTINGS, message: 'permission denied' } });

    await runs(files, readerOf([TASKS]), { every: ['todo'], since: 'all' });

    expect(files.written.get(SETTINGS) ?? '').not.toContain('todoLists');
  });
});
