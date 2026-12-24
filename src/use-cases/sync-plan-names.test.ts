import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { Bucket, LabelNames, PlanTask } from '../domain/planner.ts';
import { err, ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { PlanReaderError } from './ports/plan-reader.ts';
import type { SourceRun } from './sync-site.ts';
import { createSyncPlan } from './sync-plan.ts';

// The names of the people and of the labels of a plan are read apart from its cards. One refusal of
// such a read must not stay on a card, and must not make a card look changed.

const PLAN = { id: 'plan-1', title: 'Offsite 2026', groupId: 'group-1' };
const ROOT = 'kb/Planner/Offsite 2026';
const STATE = `${ROOT}/.sync-state.json`;
const BOARD = `${ROOT}/_board.md`;
const VENUE = `${ROOT}/To do/Book the venue.md`;
const SAM = 'u-sam';
const LABELS: LabelNames = new Map([['category1', 'Urgent']]);

const BUCKETS: ReadonlyArray<Bucket> = [{ id: 'b-todo', name: 'To do', orderHint: '1' }];

const card = (over: Partial<PlanTask> = {}): PlanTask => ({
  ...{ id: 't-venue', title: 'Book the venue', bucketId: 'b-todo', orderHint: '1', percentComplete: 0, priority: 5 },
  ...{ start: '', due: '', completed: '', created: '', assigneeIds: [SAM], labels: ['category1'], createdBy: 'Jane Doe', etag: 'W/"t-1"' },
  ...over,
});

const THROTTLED: PlanReaderError = { kind: 'throttled', message: 'too many requests' };
const GONE: PlanReaderError = { kind: 'permanent', status: 404, message: 'Resource does not exist' };

type Refusals = { readonly person?: PlanReaderError; readonly labels?: PlanReaderError };

type Ran = { readonly run: SourceRun; readonly rows: ReadonlyArray<Change>; readonly calls: ReadonlyArray<string> };

const sync = async (files: FilesFake, refused: Refusals = {}, cards: ReadonlyArray<PlanTask> = [card()], labels: LabelNames = LABELS): Promise<Ran> => {
  const rows: Change[] = [];
  const reader = createPlanReaderFake({ buckets: { [PLAN.id]: BUCKETS }, tasks: { [PLAN.id]: cards }, names: { [SAM]: 'Sam Lee' }, labelNames: { [PLAN.id]: labels } });
  const syncPlan = createSyncPlan({
    reader: {
      ...reader,
      userName: async (id) => (refused.person === undefined ? reader.userName(id) : err(refused.person)),
      labelNames: async (id) => (refused.labels === undefined ? reader.labelNames(id) : err(refused.labels)),
    },
    ...{ files, clock: createClockFake('2026-09-12T14:00:00Z'), logger: createLoggerFake(), progress: createProgressFake(), kbRoot: 'kb' },
  });
  const outcome = await syncPlan({
    ...{ plan: PLAN, dryRun: false, concurrency: 4 },
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  if (!outcome.ok) throw new Error(outcome.error.message);
  return { run: outcome.value, rows, calls: reader.calls };
};

const textOf = (files: FilesFake, path: string): string => files.written.get(path) ?? '';

type StateText = { readonly names?: unknown; readonly board?: unknown; readonly tasks: Record<string, Record<string, unknown>>; readonly retry?: unknown };

const stateOf = (files: FilesFake): StateText => JSON.parse(textOf(files, STATE)) as StateText;

// The state as version 0.3.0 left it: it kept no names, and did not say which note shows an id.
const asVersion030 = async (files: FilesFake): Promise<void> => {
  const state = stateOf(files);
  const bare = Object.entries(state.tasks).map(([id, record]) => [id, { ...record, unnamed: undefined, unlabelled: undefined }]);
  await files.writeText(STATE, JSON.stringify({ ...state, names: undefined, retry: undefined, tasks: Object.fromEntries(bare) }));
};

describe('the name of a person on a card', () => {
  it('refused one time is named as failed, and the next run puts it on the card and on the board, with no row', async () => {
    const files = createFilesFake();
    const first = await sync(files, { person: THROTTLED });

    expect(textOf(files, VENUE)).toContain('assigned_to:\n  - u-sam\n');
    expect(first.run.summary).toMatchObject({ converted: 1, failed: 1 });
    expect(first.run.notes.failed).toEqual([{ path: 'Book the venue', reason: 'the name of a person on this card could not be read: throttled: too many requests' }]);

    const second = await sync(files);

    expect(textOf(files, VENUE)).toContain('assigned_to:\n  - Sam Lee\n');
    expect(textOf(files, BOARD)).toContain('| Sam Lee |');
    expect(second.run.summary).toMatchObject({ converted: 1, failed: 0 });
    expect(second.rows).toStrictEqual([]);
    expect(stateOf(files).retry).toBeUndefined();

    expect((await sync(files)).run.summary).toMatchObject({ converted: 0, failed: 0 });
  });

  it('read before and refused now stays on a card that changed, and is no failure', async () => {
    const files = createFilesFake();
    await sync(files);
    const { run } = await sync(files, { person: THROTTLED }, [card({ percentComplete: 50, etag: 'W/"t-2"' })]);

    expect(textOf(files, VENUE)).toContain('assigned_to:\n  - Sam Lee\n');
    expect(textOf(files, BOARD)).toContain('| Sam Lee |');
    expect(run.summary).toMatchObject({ converted: 1, failed: 0 });
  });

  it('refused in three runs is given up in the report, is still asked for in each run, and comes when it can', async () => {
    const files = createFilesFake();
    await sync(files, { person: THROTTLED });
    await sync(files, { person: THROTTLED });
    const third = await sync(files, { person: THROTTLED });
    const fourth = await sync(files, { person: THROTTLED });

    expect(third.run.notes.gaveUp).toEqual([expect.objectContaining({ path: 'Book the venue' })]);
    expect(fourth.run.summary.failed).toBe(0);
    expect(fourth.run.notes.givenUp).toHaveLength(1);

    const read = await sync(files);

    expect(textOf(files, VENUE)).toContain('  - Sam Lee\n');
    expect(read.run.notes.givenUp).toStrictEqual([]);
  });

  it('of a person Microsoft no longer has stays the id, with no failure and no card written again', async () => {
    const files = createFilesFake();
    const first = await sync(files, { person: GONE });
    const second = await sync(files, { person: GONE });

    expect(textOf(files, VENUE)).toContain('  - u-sam\n');
    expect([first.run.summary.failed, second.run.summary.failed, second.run.summary.converted]).toEqual([0, 0, 0]);
  });

  it('that version 0.3.0 left as an id is put right by the first run that reads it', async () => {
    const files = createFilesFake();
    await sync(files, { person: THROTTLED });
    await asVersion030(files);
    const refusedAgain = await sync(files, { person: THROTTLED });
    const { run, rows } = await sync(files);

    expect(refusedAgain.run.summary).toMatchObject({ converted: 0, failed: 1 });
    expect(textOf(files, VENUE)).toContain('  - Sam Lee\n');
    expect(run.summary.converted).toBe(1);
    expect(rows).toStrictEqual([]);
  });

  it('that version 0.3.0 wrote as a name costs nothing after the update', async () => {
    const files = createFilesFake();
    await sync(files);
    await asVersion030(files);

    expect((await sync(files)).run.summary).toMatchObject({ converted: 0, failed: 0 });
  });

  it('left as an id on the board alone is put right there, with no card written', async () => {
    const files = createFilesFake();
    await sync(files);
    await files.writeText(BOARD, textOf(files, BOARD).replace('Sam Lee', SAM));

    expect((await sync(files)).run.summary.converted).toBe(0);
    expect(textOf(files, BOARD)).toContain('| Sam Lee |');
  });
});

describe('a board that the disk refused', () => {
  it('is drawn by the next run, although no card changed', async () => {
    const files = createFilesFake();
    const writeText: FilesFake['writeText'] = async (path, text) =>
      path === BOARD ? err({ kind: 'write-failed', path, message: 'the file is open' }) : files.writeText(path, text);
    await sync({ ...files, writeText });

    expect(files.written.has(BOARD)).toBe(false);

    await sync(files);

    expect(textOf(files, BOARD)).toContain('| Urgent |');
    expect(stateOf(files).board).toBeUndefined();
  });
});

describe('the names of the labels of a plan', () => {
  it('refused one time write no card again, take no label off a card and give no row', async () => {
    const files = createFilesFake();
    await sync(files);
    const refused = await sync(files, { labels: THROTTLED });
    const after = await sync(files);

    expect([refused.run.summary.converted, after.run.summary.converted]).toEqual([0, 0]);
    expect([...refused.rows, ...after.rows]).toStrictEqual([]);
    expect(textOf(files, VENUE)).toContain('labels:\n  - Urgent\n');
  });

  it('refused while a card changed keep the label on the card and on the board', async () => {
    const files = createFilesFake();
    await sync(files);
    const { rows } = await sync(files, { labels: THROTTLED }, [card({ percentComplete: 50, etag: 'W/"t-2"' })]);

    expect(textOf(files, VENUE)).toContain('labels:\n  - Urgent\n');
    expect(textOf(files, BOARD)).toContain('| Urgent |');
    expect(rows.map((row) => row.what)).toEqual([['status']]);
  });

  it('refused by the first run are named as failed, and the next run adds them with no row', async () => {
    const files = createFilesFake();
    const first = await sync(files, { labels: THROTTLED });
    const second = await sync(files);

    expect(first.run.notes.failed).toEqual([{ path: 'Offsite 2026', reason: 'the names of its labels could not be read: throttled: too many requests' }]);
    expect(textOf(files, VENUE)).toContain('labels:\n  - Urgent\n');
    expect(second.run.summary).toMatchObject({ converted: 1, failed: 0 });
    expect(second.rows).toStrictEqual([]);
  });

  it('refused by two runs in a row write the card one time', async () => {
    const files = createFilesFake();
    await sync(files, { labels: THROTTLED });

    expect((await sync(files, { labels: THROTTLED })).run.summary).toMatchObject({ converted: 0, failed: 1 });
  });

  it('refused by the first run after version 0.3.0 leave a card as it is, with no row', async () => {
    const files = createFilesFake();
    await sync(files);
    await asVersion030(files);
    const { run, rows } = await sync(files, { labels: THROTTLED });

    expect(run.summary).toMatchObject({ converted: 0, failed: 1 });
    expect(rows).toStrictEqual([]);
    expect(textOf(files, VENUE)).toContain('labels:\n  - Urgent\n');
  });

  it('refused by the first run after version 0.3.0 leave the board as it is', async () => {
    const files = createFilesFake();
    await sync(files);
    await asVersion030(files);
    await sync(files, { labels: THROTTLED });

    expect(textOf(files, BOARD)).toContain('| Urgent |');
  });

  it('refused after version 0.3.0 while a card changed come back on the board as soon as they are read', async () => {
    const files = createFilesFake();
    const calm = card({ id: 't-calm', title: 'Taste the menu' });
    await sync(files, {}, [card(), calm]);
    await asVersion030(files);
    const changed = [card(), card({ id: 't-calm', title: 'Taste the menu', labels: [], percentComplete: 50, etag: 'W/"t-2"' })];
    await sync(files, { labels: THROTTLED }, changed);

    expect(textOf(files, BOARD)).not.toContain('Urgent');
    expect(stateOf(files).board).toBe('unlabelled');

    const drawn = textOf(files, BOARD);
    await files.writeText(BOARD, `${drawn}\nnot drawn again`);
    await sync(files, { labels: THROTTLED }, changed);

    expect(textOf(files, BOARD)).toContain('not drawn again');

    const { run } = await sync(files, {}, changed);

    expect(run.summary.converted).toBe(0);
    expect(textOf(files, BOARD)).toContain('| Urgent |');
    expect(stateOf(files).board).toBeUndefined();
  });

  it('are not waited for on a board where no card has a label', async () => {
    const files = createFilesFake();
    await sync(files, { labels: THROTTLED }, [card({ labels: [] })]);

    expect(stateOf(files).board).toBeUndefined();
  });

  it('refused for a plan whose cards have no label are no failure', async () => {
    const { run } = await sync(createFilesFake(), { labels: THROTTLED }, [card({ labels: [] })]);

    expect(run.summary.failed).toBe(0);
  });

  it('changed in Planner after a refusal still give a row for the card', async () => {
    const files = createFilesFake();
    await sync(files);
    await sync(files, { labels: THROTTLED });
    const { rows } = await sync(files, {}, [card()], new Map([['category1', 'Critical']]));

    expect(rows.map((row) => row.what)).toEqual([['content']]);
    expect(textOf(files, VENUE)).toContain('labels:\n  - Critical\n');
  });
});
