import { describe, expect, it } from 'bun:test';
import { freeSegment } from '../domain/kb-path.ts';
import { emptyPlanState, planTaskMarks, serializePlanState, withTask } from '../domain/plan-state.ts';
import type { Bucket, PlanTask, TaskDetails } from '../domain/planner.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import type { PlanReaderFake, PlanReaderSeed } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { ProgressFake } from '../test-helpers/progress-fake.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncPlan } from './sync-plan.ts';
import type { RunNotes, RunSummary } from './sync-site.ts';

const PLAN = { id: 'plan-1', title: 'Offsite 2026', groupId: 'group-1' };
const ROOT = 'kb/Planner/Offsite 2026';
const STATE_PATH = `${ROOT}/.sync-state.json`;
const BOARD_PATH = `${ROOT}/_board.md`;

const bucket = (id: string, name: string, orderHint: string): Bucket => ({ id, name, orderHint });
const task = (id: string, title: string, over: Partial<PlanTask> = {}): PlanTask => ({
  id,
  title,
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
  etag: `W/"${id}-1"`,
  ...over,
});
const details = (description: string, etag = 'W/"d-1"'): TaskDetails => ({ description, checklist: [], references: [], etag });

const BUCKETS = { 'plan-1': [bucket('b-done', 'Done', '8585 2'), bucket('b-todo', 'To do', '8585 1')] };
// Listed with the done task first and placed earlier on its lane, so a board drawn in the listing's
// order, or in the cards' order alone, would read the wrong way round.
const TASKS = {
  'plan-1': [
    task('t-date', 'Pick a date', { bucketId: 'b-done', orderHint: '8585 0', percentComplete: 100, completed: '2026-09-01', assigneeIds: ['u-jane'] }),
    task('t-venue', 'Book the venue', { assigneeIds: ['u-jane', 'u-sam'], due: '2026-09-30', priority: 1, percentComplete: 50 }),
  ],
};
const DETAILS = { 't-venue': details('Three rooms.'), 't-date': details('') };
const NAMES = { 'u-jane': 'Jane Doe', 'u-sam': 'Sam Lee' };

const fingerprintOf = (taskId: string, taskEtag = `W/"${taskId}-1"`, detailsEtag = 'W/"d-1"'): string => `${taskEtag} ${detailsEtag}`;

const run = async (
  seeds: { reader?: PlanReaderSeed; files?: FilesFakeSeed; dryRun?: boolean; concurrency?: number; now?: string } = {}
): Promise<{
  id: string;
  kind?: string;
  summary: RunSummary;
  source: string;
  notes: RunNotes;
  files: FilesFake;
  logger: LoggerFake;
  reader: PlanReaderFake;
  progress: ProgressFake;
  ok: boolean;
  error?: StepError;
}> => {
  const files = createFilesFake(seeds.files);
  const logger = createLoggerFake();
  const reader = createPlanReaderFake({ plans: [PLAN], buckets: BUCKETS, tasks: TASKS, details: DETAILS, names: NAMES, ...seeds.reader });
  const progress = createProgressFake();
  const syncPlan = createSyncPlan({ reader, files, clock: createClockFake(seeds.now ?? '2026-09-12T14:00:00Z'), logger, progress, kbRoot: 'kb' });
  const outcome = await syncPlan({ plan: PLAN, dryRun: seeds.dryRun ?? false, concurrency: seeds.concurrency ?? 4 });
  const empty = {
    id: '',
    summary: { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
    source: PLAN.title,
    notes: { skipped: [], failed: [], givenUp: [], archived: [] },
  };
  return outcome.ok ? { ...outcome.value, files, logger, reader, progress, ok: true } : { ...empty, files, logger, reader, progress, ok: false, error: outcome.error };
};

const stateOf = (
  files: FilesFake
): {
  lastRun: string;
  source: { kind: string; id: string; name: string };
  plan: { id: string; title: string };
  tasks: Record<string, { file: string; fingerprint: string; title: string }>;
} => JSON.parse(files.written.get(STATE_PATH) ?? '{}');

// The marks a run writes for a task of the plan as `TASKS` and `DETAILS` hold it.
const marksOf = (taskId: 't-venue' | 't-date'): ReturnType<typeof planTaskMarks> | undefined => {
  const listed = TASKS['plan-1'].find((one) => one.id === taskId);
  return listed === undefined ? undefined : planTaskMarks(listed, DETAILS[taskId], []);
};

// A state a run already stamped, so the board is not owed for being new, with the ids in its pages.
const settled = (): ReturnType<typeof emptyPlanState> =>
  withTask(
    withTask({ ...emptyPlanState(PLAN), lastRun: '2026-09-11T09:00:00Z' }, 't-venue', {
      file: `${ROOT}/To do/Book the venue.md`,
      fingerprint: fingerprintOf('t-venue'),
      title: 'Book the venue',
      marks: marksOf('t-venue'),
    }),
    't-date',
    {
      file: `${ROOT}/Done/Pick a date.md`,
      fingerprint: fingerprintOf('t-date'),
      title: 'Pick a date',
      marks: marksOf('t-date'),
    }
  );

describe('syncing a Planner plan', () => {
  it('a first run reads the buckets, every task and its details, names the assignees once each, and writes one page per task under its bucket and the board', async () => {
    const done = await run();

    expect(done.summary).toMatchObject({ converted: 2, failed: 0, archived: 0 });
    expect({ id: done.id, kind: done.kind, source: done.source }).toEqual({ id: 'plan-1', kind: 'plan', source: 'Offsite 2026' });
    expect(done.reader.calls.filter((call) => call.startsWith('name:')).toSorted((left, right) => left.localeCompare(right))).toEqual(['name:u-jane', 'name:u-sam']);
    expect(new Set(done.files.written.keys())).toEqual(new Set([STATE_PATH, BOARD_PATH, `${ROOT}/To do/Book the venue.md`, `${ROOT}/Done/Pick a date.md`]));
    expect(done.files.written.get(`${ROOT}/To do/Book the venue.md`)).toContain('assigned_to:\n  - Jane Doe\n  - Sam Lee\n');
    expect(done.files.written.get(`${ROOT}/To do/Book the venue.md`)).toContain('# Book the venue\n\nThree rooms.\n');
    expect(done.files.written.get(BOARD_PATH)).toContain(
      '| To do | [Book the venue](<To do/Book the venue.md>) | in progress | Jane Doe, Sam Lee | 2026-09-30 | urgent |  |\n| Done | [Pick a date](<Done/Pick a date.md>) | done | Jane Doe |  | medium |  |'
    );
    expect(stateOf(done.files)).toMatchObject({
      plan: PLAN,
      tasks: { 't-venue': { file: `${ROOT}/To do/Book the venue.md`, fingerprint: fingerprintOf('t-venue'), title: 'Book the venue' } },
    });
    expect(done.logger.calls).toContainEqual({ level: 'info', event: 'plan.listed', meta: { plan: 'plan-1', buckets: 2, tasks: 2 } });
    expect(done.logger.calls.every((entry) => entry.event !== 'plan-state.unreadable')).toBe(true);
  });

  it('a task`s labels are named on its page and on the board from the plan`s own names, one nobody named left out, the names read once a run', async () => {
    const labelled = { 'plan-1': [task('t-venue', 'Book the venue', { labels: ['category1', 'category4'] })] };
    const done = await run({ reader: { tasks: labelled, labelNames: { 'plan-1': new Map([['category1', 'Urgent']]) } } });

    expect(done.files.written.get(`${ROOT}/To do/Book the venue.md`)).toContain('labels:\n  - Urgent\n');
    expect(done.files.written.get(BOARD_PATH)).toContain('| To do | [Book the venue](<To do/Book the venue.md>) | not started |  |  | medium | Urgent |');
    expect(done.reader.calls.filter((call) => call.startsWith('labels:'))).toEqual(['labels:plan-1']);
  });

  it('renaming a label rewrites the pages that carry it and no other', async () => {
    const tasks = { 'plan-1': [task('t-venue', 'Book the venue', { labels: ['category1'] }), task('t-date', 'Pick a date', { bucketId: 'b-done', orderHint: '8585 0' })] };
    const first = await run({ reader: { tasks, labelNames: { 'plan-1': new Map([['category1', 'Urgent']]) } } });
    const renamed = await run({
      reader: { tasks, labelNames: { 'plan-1': new Map([['category1', 'Critical']]) } },
      files: { texts: { [STATE_PATH]: first.files.written.get(STATE_PATH) ?? '' } },
    });

    expect(renamed.summary.converted).toBe(1);
    expect(renamed.files.written.get(`${ROOT}/To do/Book the venue.md`)).toContain('labels:\n  - Critical\n');
    expect(renamed.files.written.has(`${ROOT}/Done/Pick a date.md`)).toBe(false);
  });

  it('a plan whose label names cannot be read is synced without its labels, and the log says why', async () => {
    const labelled = { 'plan-1': [task('t-venue', 'Book the venue', { labels: ['category1'] })] };
    const done = await run({ reader: { tasks: labelled, failLabelNames: { kind: 'permanent', message: 'unknown command: get-planner-plan-details' } } });

    expect(done.summary.converted).toBe(1);
    expect(done.files.written.get(`${ROOT}/To do/Book the venue.md`)).not.toContain('labels:');
    expect(done.logger.calls).toContainEqual({ level: 'warn', event: 'labels.unnamed', meta: { plan: 'plan-1', cause: 'permanent' } });
  });

  it('the pages are written a window at a time, each stepped once, the state saved after every window', async () => {
    const done = await run({ concurrency: 1 });

    expect(done.progress.started).toEqual([{ total: 2, what: 'Offsite 2026' }]);
    expect(done.progress.steps).toEqual(['Pick a date', 'Book the venue']);
    expect(done.files.writeLog.filter((path) => path === STATE_PATH)).toHaveLength(3);
  });

  it('a second run reads every detail again and rewrites only the tasks whose card or details changed, leaving the board alone when nothing did', async () => {
    const untouched = await run({ files: { texts: { [STATE_PATH]: serializePlanState(settled()) } } });
    expect(untouched.summary.converted).toBe(0);
    expect(untouched.files.writeLog).toEqual([STATE_PATH]);
    expect(stateOf(untouched.files).lastRun).toBe('2026-09-12T14:00:00Z');
    expect(stateOf(untouched.files).source).toEqual({ kind: 'plan', id: 'plan-1', name: 'Offsite 2026' });

    const edited = await run({
      reader: { details: { ...DETAILS, 't-venue': details('Three rooms, one with a projector.', 'W/"d-2"') } },
      files: { texts: { [STATE_PATH]: serializePlanState(settled()) } },
    });
    expect(edited.summary.converted).toBe(1);
    expect(edited.files.writeLog.filter((path) => path.endsWith('.md'))).toEqual([`${ROOT}/To do/Book the venue.md`, BOARD_PATH]);
    expect(edited.files.moves).toStrictEqual([]);
  });

  it('a task moved to another bucket or a bucket renamed is written afresh with the old page put aside, and a task gone from the plan is put aside and named in the report', async () => {
    const moved = [task('t-venue', 'Book the venue', { bucketId: 'b-done', etag: 'W/"t-venue-2"' })];
    const done = await run({
      reader: { tasks: { 'plan-1': moved } },
      files: { texts: { [STATE_PATH]: serializePlanState(settled()), [`${ROOT}/To do/Book the venue.md`]: 'the task', [`${ROOT}/Done/Pick a date.md`]: 'the gone task' } },
    });

    expect(done.summary).toMatchObject({ converted: 1, archived: 1 });
    expect(done.files.moves.map((move) => move.to)).toEqual([
      'kb/_archive/2026-09-12/Planner/Offsite 2026/To do/Book the venue.md',
      'kb/_archive/2026-09-12/Planner/Offsite 2026/Done/Pick a date.md',
    ]);
    expect(done.notes.archived).toEqual([{ path: 'Pick a date', reason: 'no longer in the plan' }]);
    expect(done.files.written.get(`${ROOT}/_sync-report.md`)).toContain('Pick a date');
    expect(Object.keys(stateOf(done.files).tasks)).toEqual(['t-venue']);
    expect(done.files.writeLog).toContain(BOARD_PATH);

    const renamedBuckets = { 'plan-1': [bucket('b-done', 'Done', '8585 2'), bucket('b-todo', 'Next', '8585 1')] };
    const stuck = await run({
      reader: { buckets: renamedBuckets },
      files: { texts: { [STATE_PATH]: serializePlanState(settled()) }, failMoveWith: { kind: 'write-failed', path: 'x', message: 'disk is read-only' } },
    });
    expect(stuck.logger.calls).toContainEqual({ level: 'warn', event: 'supersede.failed', meta: { path: `${ROOT}/To do/Book the venue.md`, cause: 'write-failed' } });

    const renamed = await run({
      reader: { buckets: { 'plan-1': [bucket('b-done', 'Done', '8585 2'), bucket('b-todo', 'Next', '8585 1')] } },
      files: { texts: { [STATE_PATH]: serializePlanState(settled()), [`${ROOT}/To do/Book the venue.md`]: 'the task' } },
    });
    expect(renamed.summary.converted).toBe(1);
    expect(stateOf(renamed.files).tasks['t-venue']?.file).toBe(`${ROOT}/Next/Book the venue.md`);
    expect(renamed.files.moves.map((move) => move.from)).toEqual([`${ROOT}/To do/Book the venue.md`]);
  });

  it('a new task sharing a title and a bucket with one already written takes a file of its own even when listed first, and the page already there stays put', async () => {
    const tasks = { 'plan-1': [task('t-twin', 'Book the venue'), ...TASKS['plan-1']] };
    const done = await run({
      reader: { tasks, details: { ...DETAILS, 't-twin': details('A second venue.') } },
      files: { texts: { [STATE_PATH]: serializePlanState(settled()), [`${ROOT}/To do/Book the venue.md`]: 'the venue page as it was' } },
    });

    const recorded = stateOf(done.files).tasks['t-twin']?.file ?? '';
    expect(done.files.written.get(recorded)).toContain('A second venue.');
    expect(done.files.written.get(`${ROOT}/To do/Book the venue.md`)).toBe('the venue page as it was');
    expect(done.files.moves).toHaveLength(0);
  });

  it('a task renamed while its namesake changes puts only its own old page aside, and the namesake is rewritten in the file its record names', async () => {
    // Where the namesake was put while the renamed task held the plain name.
    const namesakeFile = `${ROOT}/To do/${freeSegment('Call the caterer.md', 'namesake', (name) => name === 'Call the caterer.md')}`;
    const renamed = { file: `${ROOT}/To do/Call the caterer.md`, fingerprint: 'old', title: 'Call the caterer' };
    const namesake = { file: namesakeFile, fingerprint: 'old', title: 'Call the caterer' };
    const state = withTask(withTask(emptyPlanState(PLAN), 'renamed', renamed), 'namesake', namesake);
    // Listed first, the namesake is written a window before the renamed task puts its old page aside.
    const tasks = { 'plan-1': [task('namesake', 'Call the caterer'), task('renamed', 'Book the caterer')] };
    const done = await run({
      reader: { tasks, details: { namesake: details('Ask about the menu.') } },
      files: { texts: { [STATE_PATH]: serializePlanState(state), [renamed.file]: 'the task as it was', [namesake.file]: 'the namesake as it was' } },
      concurrency: 1,
    });

    const recorded = stateOf(done.files).tasks['namesake']?.file ?? '';
    expect(done.files.written.get(recorded)).toContain('Ask about the menu.');
    expect(done.files.moves).toEqual([{ from: renamed.file, to: 'kb/_archive/2026-09-12/Planner/Offsite 2026/To do/Call the caterer.md' }]);
    expect(done.files.written.get('kb/_archive/2026-09-12/Planner/Offsite 2026/To do/Call the caterer.md')).toBe('the task as it was');
  });

  it('a task whose details cannot be read is reported as failed and kept as it was, still on the board; an assignee who cannot be named is shown by id', async () => {
    const done = await run({ reader: { failDetailsOf: ['t-venue'], failNamesOf: ['u-sam'] }, files: { texts: { [STATE_PATH]: serializePlanState(settled()) } } });

    expect(done.summary).toMatchObject({ converted: 0, failed: 1, archived: 0 });
    expect(done.notes.failed).toEqual([{ path: 'Book the venue', reason: 'Graph is busy' }]);
    expect(stateOf(done.files).tasks['t-venue']).toBeDefined();
    expect(done.files.written.get(BOARD_PATH)).toContain('| To do | [Book the venue](<To do/Book the venue.md>) | in progress | Jane Doe, u-sam |');
    expect(done.logger.calls).toContainEqual({ level: 'warn', event: 'assignee.unnamed', meta: { user: 'u-sam', cause: 'permanent' } });
  });

  // Given up on, then gone from the source: nobody can fix it now, and named as failed it would stay in
  // every report.
  it('a task given up on and then gone from the plan is no longer named as given up', async () => {
    const state = { ...emptyPlanState(PLAN), retry: { 't-gone': { attempts: 3, version: 'unread', name: 'Old task', reason: 'Graph is busy' } } };
    const done = await run({ files: { texts: { [STATE_PATH]: serializePlanState(state) } } });

    expect(done.notes.givenUp).toHaveLength(0);
    expect(JSON.parse(done.files.written.get(STATE_PATH) ?? '{}').retry).toBeUndefined();
  });

  // Every task's details are read on every run, so a task whose details cannot be read is asked for
  // again each time: named as a failure for three runs, then once as given up, its count staying put.
  it('a task whose details cannot be read three runs running is named once as given up, and a task read again leaves nothing behind', async () => {
    const failing = async (carried?: Awaited<ReturnType<typeof run>>): ReturnType<typeof run> =>
      run({ reader: { failDetailsOf: ['t-venue'] }, files: { texts: carried === undefined ? {} : { [STATE_PATH]: carried.files.written.get(STATE_PATH) ?? '' } } });
    const third = await failing(await failing(await failing()));
    const fourth = await failing(third);
    const venue = [{ path: 'Book the venue', reason: 'Graph is busy' }];

    expect(third.notes.gaveUp).toEqual(venue);
    expect(third.summary.failed).toBe(1);
    expect(fourth.summary.failed).toBe(0);
    expect(fourth.notes.givenUp).toEqual(venue);
    expect(fourth.files.written.get(STATE_PATH)).toBe(third.files.written.get(STATE_PATH));

    const read = await run({ now: '2026-09-13T14:00:00Z', files: { texts: { [STATE_PATH]: fourth.files.written.get(STATE_PATH) ?? '' } } });

    expect(JSON.parse(read.files.written.get(STATE_PATH) ?? '{}').retry).toBeUndefined();
  });

  it('a page that will not write three runs running is left alone by the fourth, until the task changes', async () => {
    const failing = async (carried?: Awaited<ReturnType<typeof run>>): ReturnType<typeof run> =>
      run({ files: { texts: carried === undefined ? {} : { [STATE_PATH]: carried.files.written.get(STATE_PATH) ?? '' }, failWritesMatching: 'Book the venue.md' } });
    const third = await failing(await failing(await failing()));
    const fourth = await failing(third);

    expect(third.notes.gaveUp).toEqual([{ path: 'Book the venue', reason: `cannot write ${ROOT}/To do/Book the venue.md` }]);
    expect(fourth.summary.failed).toBe(0);
    expect(fourth.progress.started).toEqual([{ total: 0, what: 'Offsite 2026' }]);

    const changed = await run({
      reader: { details: { ...DETAILS, 't-venue': details('Four rooms.', 'W/"d-2"') } },
      files: { texts: { [STATE_PATH]: fourth.files.written.get(STATE_PATH) ?? '' } },
    });

    expect(changed.summary.converted).toBe(1);
  });

  it('a plan whose buckets or tasks cannot be listed ends the run naming the step', async () => {
    const buckets = await run({ reader: { failBuckets: { kind: 'auth', message: 'sign-in has lapsed' } } });
    const tasks = await run({ reader: { failTasks: { kind: 'transient', message: 'Graph is busy' } } });

    expect(buckets.error).toEqual({ step: 'listBuckets', cause: 'auth', message: 'sign-in has lapsed' });
    expect(tasks.error).toEqual({ step: 'listTasks', cause: 'transient', message: 'Graph is busy' });
  });

  it('a dry run lists the plan, reads every detail, says how many pages it would write, and writes nothing, asking no names', async () => {
    const done = await run({ dryRun: true });
    const oneUnreadable = await run({ dryRun: true, reader: { failDetailsOf: ['t-date'] } });

    expect(done.summary).toEqual({ converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 2 });
    expect(done.files.writeLog).toHaveLength(0);
    expect(done.reader.calls.some((call) => call.startsWith('name:'))).toBe(false);
    expect(oneUnreadable.summary.queued).toBe(1);
  });

  it('a state file this version cannot read is started over with a warning, one that cannot be saved stops the run, and a page that will not write is reported', async () => {
    const restarted = await run({ files: { texts: { [STATE_PATH]: '{"version":99,"source":{"kind":"plan","id":"plan-1","name":"S"}}' } } });
    expect(restarted.summary.converted).toBe(2);
    expect(restarted.logger.calls).toContainEqual({ level: 'warn', event: 'plan-state.unreadable', meta: { plan: 'plan-1', cause: 'state is version 99, not 1' } });

    const garbled = await run({ files: { texts: { [STATE_PATH]: '{not json' } } });
    expect(garbled.logger.calls.filter((entry) => entry.event === 'plan-state.unreadable')).toHaveLength(1);

    const unsaved = await run({ concurrency: 1, files: { failWritesMatching: '.sync-state.json' } });
    expect(unsaved.error?.step).toBe('saveState');
    expect(unsaved.files.writeLog.filter((path) => path.endsWith('.md'))).toEqual([`${ROOT}/Done/Pick a date.md`]);

    const unstamped = await run({ files: { texts: { [STATE_PATH]: serializePlanState(settled()) }, failWritesMatching: '.sync-state.json' } });
    expect(unstamped.error?.step).toBe('saveState');
    expect(unstamped.files.written.has(`${ROOT}/_sync-report.md`)).toBe(false);

    const unwritten = await run({ files: { failWritesMatching: 'Pick a date' } });
    expect(unwritten.summary).toMatchObject({ converted: 1, failed: 1 });
    expect(unwritten.notes.failed).toEqual([{ path: 'Pick a date', reason: `cannot write ${ROOT}/Done/Pick a date.md` }]);
    expect(unwritten.logger.calls).toContainEqual({ level: 'warn', event: 'task.failed', meta: { task: 't-date', cause: 'write-failed' } });
    expect(Object.keys(stateOf(unwritten.files).tasks)).toEqual(['t-venue']);
  });

  it('two tasks sharing a title in one bucket take different files, a board that will not write is logged, and an empty plan gets a board saying so', async () => {
    const twins = { 'plan-1': [task('one', 'Call the caterer'), task('two', 'Call the caterer')] };
    const done = await run({ reader: { tasks: twins } });
    expect(new Set(Object.values(stateOf(done.files).tasks).map((record) => record.file)).size).toBe(2);

    const stuck = await run({ files: { failWritesMatching: '_board' } });
    expect(stuck.summary.converted).toBe(2);
    expect(stuck.logger.calls).toContainEqual({ level: 'warn', event: 'board.failed', meta: { cause: 'write-failed' } });

    const empty = await run({ reader: { tasks: {} } });
    expect(empty.files.written.get(BOARD_PATH)).toContain('_No tasks._');

    const state = withTask(emptyPlanState(PLAN), 'gone', { file: `${ROOT}/Done/Retired.md`, fingerprint: 'x', title: 'Retired' });
    const unmoved = await run({ files: { texts: { [STATE_PATH]: serializePlanState(state) }, failMoveWith: { kind: 'write-failed', path: 'x', message: 'disk is read-only' } } });
    expect(unmoved.logger.calls).toContainEqual({ level: 'warn', event: 'archive.failed', meta: { path: `${ROOT}/Done/Retired.md`, cause: 'write-failed' } });
  });

  it('three tasks sharing a title in one bucket land in three files, even when their ids open alike', async () => {
    const done = await run({ reader: { tasks: { 'plan-1': ['caterer-1', 'caterer-2', 'caterer-3'].map((id) => task(id, 'Call the caterer')) } } });

    expect(new Set(Object.values(stateOf(done.files).tasks).map((record) => record.file)).size).toBe(3);
  });
});

// A plan renamed in Planner: update reads its title by id and names the title its files were written
// under. Every task is placed again in the folder of the new title, the old copies go to the archive
// as for any move, and so do the files of the old folder itself.
describe('a plan renamed since its files were written', () => {
  it('writes its tasks and its board under the new title, and puts each old page and the old folder`s own files aside', async () => {
    const first = await run();
    const files = createFilesFake({ texts: Object.fromEntries(first.files.written) });
    const renamed = { ...PLAN, title: 'Offsite 2027' };
    const reader = createPlanReaderFake({ plans: [renamed], buckets: BUCKETS, tasks: TASKS, details: DETAILS, names: NAMES });
    const logger = createLoggerFake();
    const syncPlan = createSyncPlan({ reader, files, clock: createClockFake('2026-09-13T14:00:00Z'), logger, progress: createProgressFake(), kbRoot: 'kb' });

    const done = await syncPlan({ plan: renamed, formerTitle: PLAN.title, dryRun: false, concurrency: 4 });

    const NEW = 'kb/Planner/Offsite 2027';
    expect(done.ok).toBe(true);
    expect(files.written.get(`${NEW}/_board.md`)).toContain('Book the venue');
    expect(JSON.parse(files.written.get(`${NEW}/.sync-state.json`) ?? '{}').source.name).toBe('Offsite 2027');
    expect([...files.written.keys()].filter((path) => path.startsWith(`${ROOT}/`))).toStrictEqual([]);
    expect(files.written.get('kb/_archive/2026-09-13/Planner/Offsite 2026/_board.md')).toBe(first.files.written.get(BOARD_PATH));
    // The folder's own files that are there, and no other: this one never held a cursor file or a report.
    const own = files.moves.map((move) => move.from).filter((from) => !/\/(To do|Done)\//.test(from));
    expect(new Set(own)).toStrictEqual(new Set([STATE_PATH, BOARD_PATH]));
    expect(own).toHaveLength(2);
    expect(logger.calls.filter((call) => call.level === 'warn')).toStrictEqual([]);
  });

  const renaming = async (
    texts: Record<string, string>,
    title: string,
    seed: Partial<PlanReaderSeed> = {},
    disk: Omit<FilesFakeSeed, 'texts'> = {}
  ): Promise<{ files: FilesFake; logger: LoggerFake; done: Awaited<ReturnType<ReturnType<typeof createSyncPlan>>> }> => {
    const files = createFilesFake({ texts, ...disk });
    const logger = createLoggerFake();
    const renamed = { ...PLAN, title };
    const reader = createPlanReaderFake({ plans: [renamed], buckets: BUCKETS, tasks: TASKS, details: DETAILS, names: NAMES, ...seed });
    const syncPlan = createSyncPlan({ reader, files, clock: createClockFake('2026-09-13T14:00:00Z'), logger, progress: createProgressFake(), kbRoot: 'kb' });
    return { files, logger, done: await syncPlan({ plan: renamed, formerTitle: PLAN.title, dryRun: false, concurrency: 4 }) };
  };

  // Windows and macOS read both names as one folder: moved, the run would put its own new state aside.
  it('a title changed in letter case alone keeps its folder and moves nothing', async () => {
    const first = await run();
    const { files, done } = await renaming(Object.fromEntries(first.files.written), 'OFFSITE 2026');

    expect(done.ok).toBe(true);
    expect(files.moves).toStrictEqual([]);
    expect(JSON.parse(files.written.get(STATE_PATH) ?? '{}').source.name).toBe('Offsite 2026');
    expect([...files.written.keys()].some((path) => path.startsWith('kb/Planner/OFFSITE 2026/'))).toBe(false);
  });

  // Moved in, the plan would write over the pages, the state and the board of the other one.
  it('a new title whose folder holds another plan stops the plan, and writes nothing', async () => {
    const first = await run();
    const other = serializePlanState(emptyPlanState({ id: 'plan-2', title: 'Offsite 2027', groupId: 'group-1' }));
    const { files, done } = await renaming({ ...Object.fromEntries(first.files.written), 'kb/Planner/Offsite 2027/.sync-state.json': other }, 'Offsite 2027');

    expect(done.ok).toBe(false);
    expect(done.ok ? undefined : done.error).toMatchObject({ step: 'placePlan', cause: 'folder-taken' });
    expect(done.ok ? '' : done.error.message).toBe('the folder of the title Offsite 2027 holds another plan; rename one of them');
    expect(files.writeLog).toStrictEqual([]);
    expect(files.moves).toStrictEqual([]);
  });

  // A run that stopped after it saved the state under the new title, and before it put the old
  // folder's own files aside, leaves this plan's state in the new folder.
  it('a new title whose folder holds this plan`s own state, left by a move that stopped half way, finishes the move', async () => {
    const first = await run();
    const own = serializePlanState(emptyPlanState({ ...PLAN, title: 'Offsite 2027' }));
    const { files, done } = await renaming({ ...Object.fromEntries(first.files.written), 'kb/Planner/Offsite 2027/.sync-state.json': own }, 'Offsite 2027');

    expect(done.ok).toBe(true);
    expect(files.written.get('kb/Planner/Offsite 2027/_board.md')).toContain('Book the venue');
    expect(files.written.has('kb/_archive/2026-09-13/Planner/Offsite 2026/.sync-state.json')).toBe(true);
  });

  // Whose state it is cannot be told, so the plan does not move in, and the error names the read rather
  // than another plan: renaming a plan would not cure a disk that will not read.
  it('a new title whose folder holds a state that will not read stops the plan naming why, and writes nothing', async () => {
    const first = await run();
    const texts = Object.fromEntries(first.files.written);
    const broken = await renaming({ ...texts, 'kb/Planner/Offsite 2027/.sync-state.json': '{"source":' }, 'Offsite 2027');
    const failing = await renaming(texts, 'Offsite 2027', {}, { failReadWith: { kind: 'read-failed', path: 'kb', message: 'disk error' } });

    expect(broken.done.ok ? undefined : broken.done.error).toMatchObject({ step: 'placePlan', cause: 'invalid-json' });
    expect(failing.done.ok ? undefined : failing.done.error).toMatchObject({ step: 'placePlan', cause: 'read-failed' });
    expect(failing.done.ok ? '' : failing.done.error.message).toContain('disk error');
    expect([...broken.files.writeLog, ...failing.files.writeLog]).toStrictEqual([]);
    expect([...broken.files.moves, ...failing.files.moves]).toStrictEqual([]);
  });

  it('a file of the old folder that will not move aside is logged, and the plan still lands under the new title', async () => {
    const first = await run();
    const held = { kind: 'write-failed', path: 'kb', message: 'held open' } as const;
    const { files, logger, done } = await renaming(Object.fromEntries(first.files.written), 'Offsite 2027', {}, { failMoveWith: held });

    expect(done.ok).toBe(true);
    expect(files.written.get('kb/Planner/Offsite 2027/_board.md')).toContain('Book the venue');
    expect(logger.calls).toContainEqual({ level: 'warn', event: 'archive.failed', meta: { path: STATE_PATH, cause: 'write-failed' } });
  });

  it('a renamed plan with no page to write still draws its board in the new folder', async () => {
    const first = await run({ reader: { tasks: { 'plan-1': [] } } });
    const { files } = await renaming(Object.fromEntries(first.files.written), 'Offsite 2027', { tasks: { 'plan-1': [] } });

    expect(files.written.has('kb/Planner/Offsite 2027/_board.md')).toBe(true);
  });

  it('a title that gives the same folder, or a dry run, moves nothing', async () => {
    const first = await run();
    const files = createFilesFake({ texts: Object.fromEntries(first.files.written) });
    const reader = createPlanReaderFake({ plans: [PLAN], buckets: BUCKETS, tasks: TASKS, details: DETAILS, names: NAMES });
    const syncPlan = createSyncPlan({ reader, files, clock: createClockFake('2026-09-13T14:00:00Z'), logger: createLoggerFake(), progress: createProgressFake(), kbRoot: 'kb' });

    await syncPlan({ plan: PLAN, formerTitle: PLAN.title, dryRun: false, concurrency: 4 });
    await syncPlan({ plan: { ...PLAN, title: 'Offsite 2027' }, formerTitle: PLAN.title, dryRun: true, concurrency: 4 });

    expect(files.moves).toStrictEqual([]);
  });
});

// A file a source lets go that would not move under the archive leaves the record all the same, so it
// is handed on, and the ledger keeps its move owed.
describe('handing on the files of a plan that will not move aside', () => {
  const OLD = `${ROOT}/To do/Book the venue.md`;
  const RETIRED = `${ROOT}/Done/Retired.md`;
  const held = { kind: 'write-failed', path: OLD, message: 'held open' } as const;

  const handing = async (): Promise<ReadonlyArray<string>> => {
    const handed: string[] = [];
    const state = withTask(settled(), 'gone', { file: RETIRED, fingerprint: 'x', title: 'Retired' });
    const syncPlan = createSyncPlan({
      reader: createPlanReaderFake({
        plans: [PLAN],
        buckets: { 'plan-1': [bucket('b-done', 'Done', '8585 2'), bucket('b-todo', 'Next', '8585 1')] },
        tasks: TASKS,
        details: DETAILS,
        names: NAMES,
      }),
      files: createFilesFake({ texts: { [STATE_PATH]: serializePlanState(state), [OLD]: 'the task as it was', [RETIRED]: 'the retired task' }, failMoveWith: held }),
      clock: createClockFake('2026-09-12T14:00:00Z'),
      logger: createLoggerFake(),
      progress: createProgressFake(),
      kbRoot: 'kb',
      writeDown: async (missed) => {
        handed.push(...missed.map((entry) => entry.path));
      },
    });
    await syncPlan({ plan: PLAN, dryRun: false, concurrency: 4 });
    return handed;
  };

  it('the earlier page of a task filed under a renamed bucket is handed on when it will not move aside', async () => {
    expect(await handing()).toContain(OLD);
  });

  it('the page of a task gone from the plan is handed on when it will not move aside', async () => {
    expect(await handing()).toContain(RETIRED);
  });

  it('a file of the old folder of a renamed plan is handed on when it will not move aside', async () => {
    const first = await run();
    const handed: string[] = [];
    const renamed = { ...PLAN, title: 'Offsite 2027' };
    const syncPlan = createSyncPlan({
      reader: createPlanReaderFake({ plans: [renamed], buckets: BUCKETS, tasks: TASKS, details: DETAILS, names: NAMES }),
      files: createFilesFake({ texts: Object.fromEntries(first.files.written), failMoveWith: held }),
      clock: createClockFake('2026-09-13T14:00:00Z'),
      logger: createLoggerFake(),
      progress: createProgressFake(),
      kbRoot: 'kb',
      writeDown: async (missed) => {
        handed.push(...missed.map((entry) => entry.path));
      },
    });
    await syncPlan({ plan: renamed, formerTitle: PLAN.title, dryRun: false, concurrency: 4 });

    expect(handed).toContain(STATE_PATH);
  });
});
