import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { emptyPlanState, serializePlanState, withTask } from '../domain/plan-state.ts';
import type { Bucket, PlanTask, TaskDetails } from '../domain/planner.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncPlan } from './sync-plan.ts';
import type { SourceRun } from './sync-site.ts';

const PLAN = { id: 'plan-1', title: 'Offsite 2026', groupId: 'group-1' };
const ROOT = 'kb/Planner/Offsite 2026';
const STATE_PATH = `${ROOT}/.sync-state.json`;
const NOTE = 'Planner/Offsite 2026/To do/Book the venue.md';

const BUCKETS: ReadonlyArray<Bucket> = [
  { id: 'b-todo', name: 'To do', orderHint: '8585 1' },
  { id: 'b-done', name: 'Done', orderHint: '8585 2' },
];

const task = (over: Partial<PlanTask> = {}): PlanTask => ({
  id: 't-venue',
  title: 'Book the venue',
  bucketId: 'b-todo',
  orderHint: '8585 1',
  percentComplete: 0,
  priority: 5,
  start: '',
  due: '',
  completed: '',
  created: '2026-08-20T09:12:00Z',
  assigneeIds: [],
  labels: [],
  createdBy: 'Jane Doe',
  etag: 'W/"t-1"',
  ...over,
});

const details = (over: Partial<TaskDetails> = {}): TaskDetails => ({ description: 'Three rooms.', checklist: [], references: [], etag: 'W/"d-1"', ...over });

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

type Board = { readonly task: PlanTask; readonly details: TaskDetails };

const sync = async (
  files: FilesFake,
  board: ReadonlyArray<Board>,
  options: { readonly record?: RecordChanges; readonly at?: string; readonly dryRun?: boolean } = {}
): Promise<Result<SourceRun, StepError>> =>
  createSyncPlan({
    reader: createPlanReaderFake({
      plans: [PLAN],
      buckets: { [PLAN.id]: BUCKETS },
      tasks: { [PLAN.id]: board.map((entry) => entry.task) },
      details: Object.fromEntries(board.map((entry) => [entry.task.id, entry.details])),
    }),
    files,
    clock: createClockFake(options.at ?? '2026-09-12T14:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
  })({ plan: PLAN, dryRun: options.dryRun ?? false, concurrency: 4, recordChanges: options.record });

// The plan synced once the day before, then again with what it holds now: the rows of the second run.
const rowsAfter = async (before: ReadonlyArray<Board>, now: ReadonlyArray<Board>): Promise<ReadonlyArray<Change>> => {
  const files = createFilesFake();
  await sync(files, before, { at: '2026-09-11T14:00:00Z' });
  const seen = recorder(files);
  await sync(files, now, { record: seen.record });
  return seen.rows;
};

const VENUE: Board = { task: task(), details: details() };

describe('the change rows of a Planner plan', () => {
  it('a task new in the plan gives an added row with its id and its note, and its note names the task, the plan and the bucket', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, [VENUE], { record: seen.record });

    expect(seen.rows).toEqual([{ sourceKind: 'plan', source: 'Offsite 2026', key: 't-venue', kind: 'added', what: [], who: 'unknown', path: NOTE }]);
    expect(files.written.get(`kb/${NOTE}`)).toContain('task_id: t-venue\nplan_id: plan-1\nbucket_id: b-todo\n');
  });

  it('a task whose progress changed gives an updated row with status', async () => {
    const rows = await rowsAfter([VENUE], [{ task: task({ percentComplete: 50, etag: 'W/"t-2"' }), details: details() }]);

    expect(rows).toEqual([{ sourceKind: 'plan', source: 'Offsite 2026', key: 't-venue', kind: 'updated', what: ['status'], who: 'unknown', path: NOTE }]);
  });

  it('a task given a due day gives an updated row with due', async () => {
    const rows = await rowsAfter([VENUE], [{ task: task({ due: '2026-09-30', etag: 'W/"t-2"' }), details: details() }]);

    expect(rows.map((row) => [row.kind, row.what])).toEqual([['updated', ['due']]]);
  });

  it('a task whose description changed gives an updated row with content', async () => {
    const rows = await rowsAfter([VENUE], [{ task: task(), details: details({ description: 'Four rooms.', etag: 'W/"d-2"' }) }]);

    expect(rows.map((row) => [row.kind, row.what])).toEqual([['updated', ['content']]]);
  });

  it('a task moved to a different bucket gives a moved row with bucket, the path it had and its earlier note in the archive', async () => {
    const rows = await rowsAfter([VENUE], [{ task: task({ bucketId: 'b-done', etag: 'W/"t-2"' }), details: details() }]);

    expect(rows).toEqual([
      {
        sourceKind: 'plan',
        source: 'Offsite 2026',
        key: 't-venue',
        kind: 'moved',
        what: ['bucket'],
        who: 'unknown',
        path: 'Planner/Offsite 2026/Done/Book the venue.md',
        previousPath: NOTE,
        archivePath: `_archive/2026-09-12/${NOTE}`,
      },
    ]);
  });

  it('a task that only changed its place in the order of its bucket gives no row', async () => {
    const rows = await rowsAfter([VENUE], [{ task: task({ orderHint: '8585 0', etag: 'W/"t-2"' }), details: details() }]);

    expect(rows).toStrictEqual([]);
  });

  it('a task gone from the plan gives a removed row with the note it had and where that note went in the archive', async () => {
    const rows = await rowsAfter([VENUE], []);

    expect(rows).toEqual([
      { sourceKind: 'plan', source: 'Offsite 2026', key: 't-venue', kind: 'removed', what: [], who: 'unknown', path: NOTE, archivePath: `_archive/2026-09-12/${NOTE}` },
    ]);
  });

  it('a run where the plan did not change gives no row', async () => {
    const files = createFilesFake();
    await sync(files, [VENUE], { at: '2026-09-11T14:00:00Z' });
    const seen = recorder(files);

    await sync(files, [VENUE], { record: seen.record });

    expect(seen.stateAtRecord).toStrictEqual([]);
  });

  it('the row of a task is on disk before the state file holds the task', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, [VENUE], { record: seen.record });

    expect(seen.stateAtRecord).toEqual([undefined]);
    expect(files.written.get(STATE_PATH)).toContain('t-venue');
  });

  it('a row the change file refuses stops the plan before its state holds the task, so the next run gives the row again', async () => {
    const files = createFilesFake();
    const refused: StepError = { step: 'recordChanges', cause: 'write-failed', message: 'the disk is full' };

    const outcome = await sync(files, [VENUE], { record: recorder(files, refused).record });

    expect(outcome).toEqual({ ok: false, error: refused });
    expect(files.written.has(STATE_PATH)).toBe(false);
  });

  it('a store written before the ids gives no row on its first run, writes the ids in each note, and the run after it gives no row either', async () => {
    const before = withTask({ ...emptyPlanState(PLAN), lastRun: '2026-09-11T09:00:00Z' }, 't-venue', {
      file: `kb/${NOTE}`,
      fingerprint: 'W/"t-1" W/"d-1"',
      title: 'Book the venue',
    });
    const files = createFilesFake({ texts: { [STATE_PATH]: serializePlanState(before), [`kb/${NOTE}`]: '# Book the venue\n' } });
    const seen = recorder(files);

    await sync(files, [VENUE], { record: seen.record });
    await sync(files, [VENUE], { record: seen.record, at: '2026-09-13T14:00:00Z' });

    expect(seen.rows).toStrictEqual([]);
    expect(files.written.get(`kb/${NOTE}`)).toContain('task_id: t-venue\nplan_id: plan-1\nbucket_id: b-todo\n');
  });

  it('a dry run gives no row', async () => {
    const files = createFilesFake();
    const seen = recorder(files);

    await sync(files, [VENUE], { record: seen.record, dryRun: true });

    expect(seen.stateAtRecord).toStrictEqual([]);
  });
});

// A version before this one cut each day out of the UTC text. The card did not change in Planner, so its
// etag is the same, and the note is only put right.
describe('a day that an earlier run read wrong', () => {
  const twice = async (before: Partial<PlanTask>, now: Partial<PlanTask>): Promise<{ rows: ReadonlyArray<Change>; note: string; writes: number }> => {
    const files = createFilesFake();
    await sync(files, [{ task: task(before), details: details() }], { at: '2026-09-11T14:00:00Z' });
    const seen = recorder(files);
    const board = [{ task: task(now), details: details() }];
    await sync(files, board, { record: seen.record });
    await sync(files, board, { record: seen.record, at: '2026-09-13T14:00:00Z' });
    return { rows: seen.rows, note: files.written.get(`kb/${NOTE}`) ?? '', writes: files.writeLog.filter((path) => path === `kb/${NOTE}`).length };
  };

  it('is put right in the note by the next run, one time and with no row', async () => {
    const due = await twice({ due: '2026-12-23' }, { due: '2026-12-24' });
    const start = await twice({ start: '2026-12-23' }, { start: '2026-12-24' });
    const done = { percentComplete: 100 };
    const completed = await twice({ ...done, completed: '2026-12-23' }, { ...done, completed: '2026-12-24' });

    expect([due, start, completed].map((ran) => [ran.rows, ran.writes])).toEqual([
      [[], 2],
      [[], 2],
      [[], 2],
    ]);
    expect([due.note, start.note, completed.note].map((note) => note.includes('"2026-12-24"'))).toEqual([true, true, true]);
  });

  it('stays owed when the note cannot be written', async () => {
    const files = createFilesFake();
    await sync(files, [{ task: task({ percentComplete: 100, completed: '2026-12-23' }), details: details() }], { at: '2026-09-11T14:00:00Z' });
    const board = [{ task: task({ percentComplete: 100, completed: '2026-12-24' }), details: details() }];
    const stuck = createFilesFake({ texts: Object.fromEntries(files.written), failWritesMatching: 'Book the venue' });
    await sync(stuck, board);
    const free = createFilesFake({ texts: Object.fromEntries(stuck.written) });

    await sync(free, board, { at: '2026-09-13T14:00:00Z' });

    expect(free.written.get(`kb/${NOTE}`)).toContain('completed: "2026-12-24"');
  });

  it('is written one time when the run is killed on its way', async () => {
    const board = (day: string): ReadonlyArray<Board> =>
      ['a', 'b', 'c', 'd', 'e'].map((id) => ({ task: task({ id, title: `Task ${id}`, percentComplete: 100, completed: day }), details: details() }));
    const files = createFilesFake();
    await sync(files, board('2026-12-23'), { at: '2026-09-11T14:00:00Z' });
    const states: string[] = [];
    const watched: FilesFake = {
      ...files,
      writeText: async (path, text) => {
        if (path === STATE_PATH) states.push(text);
        return files.writeText(path, text);
      },
    };
    await sync(watched, board('2026-12-24'));
    // The state after the first window of four is all that a killed run leaves.
    const resumed = createFilesFake({ texts: { ...Object.fromEntries(files.written), [STATE_PATH]: states[0] ?? '' } });

    await sync(resumed, board('2026-12-24'), { at: '2026-09-13T14:00:00Z' });

    expect(resumed.writeLog.filter((path) => path.includes('/Task '))).toEqual([`${ROOT}/To do/Task e.md`]);
  });

  it('is not what a task with an unread description of the last run shows, so its note stays', async () => {
    const files = createFilesFake();
    await sync(files, [VENUE], { at: '2026-09-11T14:00:00Z' });
    const state: unknown = JSON.parse(files.written.get(STATE_PATH) ?? '{}');
    const unread = { ...(state as object), retry: { 't-venue': { attempts: 1, version: 'unread', name: 'Book the venue', reason: 'busy' } } };
    const again = createFilesFake({ texts: { ...Object.fromEntries(files.written), [STATE_PATH]: JSON.stringify(unread) } });

    await sync(again, [VENUE]);

    expect(again.writeLog).not.toContain(`kb/${NOTE}`);
  });
});

// Version 0.3.0 saved the ages at the end of a run only, so a run killed on its way left a task with its
// note and its marks, and no age.
describe('a plan whose last run, by an earlier version, was killed after it wrote a new task', () => {
  it('is read to its end by the next run, which writes the task that is still missing and no note twice', async () => {
    const boardOf = (ids: ReadonlyArray<string>): ReadonlyArray<Board> => ids.map((id) => ({ task: task({ id, title: `Task ${id}` }), details: details() }));
    const files = createFilesFake();
    await sync(files, boardOf(['a', 'b']), { at: '2026-09-11T14:00:00Z' });
    const state: unknown = JSON.parse(files.written.get(STATE_PATH) ?? '{}');
    const killed = { ...(state as object), ages: { a: {} } };
    const resumed = createFilesFake({ texts: { ...Object.fromEntries(files.written), [STATE_PATH]: JSON.stringify(killed) } });

    const ran = await sync(resumed, boardOf(['a', 'b', 'c']));

    expect(ran.ok).toBe(true);
    expect(resumed.writeLog.filter((path) => path.includes('/Task '))).toEqual([`${ROOT}/To do/Task c.md`]);
  });
});
