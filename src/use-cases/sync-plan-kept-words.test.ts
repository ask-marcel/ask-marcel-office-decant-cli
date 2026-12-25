import { describe, expect, it } from 'bun:test';
import type { PlanTask } from '../domain/planner.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { refusingReads } from '../test-helpers/refusing-reads.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createRepairs } from './repairs.ts';
import { withSteadyWrites } from './steady-files.ts';
import { createSyncPlan } from './sync-plan.ts';

const PLAN = { id: 'p1', title: 'Offsite', groupId: 'g1' };
const ROOT = 'kb/Planner/Offsite';
const [CARD, BOARD, STATE] = [`${ROOT}/To do/Venue.md`, `${ROOT}/_board.md`, `${ROOT}/.sync-state.json`];
const TASK: PlanTask = {
  ...{ id: 't1', title: 'Venue', bucketId: 'b1', orderHint: '1', percentComplete: 100, priority: 5, assigneeIds: ['u1'], labels: [], createdBy: 'Jane Doe', etag: 'e1' },
  ...{ start: '2026-12-10', due: '2026-12-19', completed: '2026-12-19', created: '2026-12-01T09:00:00Z' },
};
const EARLY = { start: '2026-12-09', due: '2026-12-18', completed: '2026-12-18' };

// One run of the plan, and the copies that it told of.
const run = async (files: FilesFake, tasks: ReadonlyArray<PlanTask>, day: string, names: Readonly<Record<string, string>> = { u1: 'Ana' }): Promise<ReadonlyArray<string>> => {
  const repairs = createRepairs();
  const clock = createClockFake(`2026-12-${day}T10:00:00Z`);
  const reader = createPlanReaderFake({ plans: [PLAN], buckets: { p1: [{ id: 'b1', name: 'To do', orderHint: '1' }] }, tasks: { p1: tasks }, names });
  const steady = withSteadyWrites(files, { clock, kbRoot: 'kb', repairs });
  const done = await createSyncPlan({ repairs, reader, files: steady, clock, logger: createLoggerFake(), progress: createProgressFake(), kbRoot: 'kb' })({
    ...{ plan: PLAN, dryRun: false, concurrency: 1 },
  });
  if (!done.ok) throw new Error(done.error.message);
  return repairs.copies();
};

// A copy of version 0.3.0, which gave the day before.
const older = async (days: Partial<PlanTask> = EARLY, names?: Readonly<Record<string, string>>): Promise<FilesFake> => {
  const files = createFilesFake();
  await run(files, [{ ...TASK, ...days }], '22', names);
  return files;
};
const write = (files: FilesFake, change: (note: string) => string): ReadonlyArray<string> =>
  [CARD, BOARD].map((path) => {
    const own = change(files.written.get(path) ?? '');
    files.written.set(path, own);
    return own;
  });
const copyOf = (path: string): string => path.replace('kb/', 'kb/_archive/2026-12-24/');

describe('the card of a task and the board with a wrong day of version 0.3.0', () => {
  it('leave no copy when nobody wrote in them', async () => {
    for (const days of [EARLY, { due: EARLY.due }, { completed: EARLY.completed }, { completed: '2026-12-20' }, { start: EARLY.start }]) {
      const files = await older(days);

      expect(await run(files, [TASK], '24')).toStrictEqual([]);
      expect(files.written.get(CARD)).toContain('start: "2026-12-10"\ndue: "2026-12-19"\ncompleted: "2026-12-19"\n');
      expect(files.written.get(BOARD)).toContain('| 2026-12-19 |');
    }
  });

  it('keep the lines below them, and leave a copy', async () => {
    const files = await older();
    const own = write(files, (note) => `${note}\nAsk Ben\n`);

    expect(await run(files, [TASK], '24')).toEqual([copyOf(CARD), copyOf(BOARD)]);
    expect([CARD, BOARD].map((path) => files.written.get(copyOf(path)))).toEqual([...own]);
    for (const path of [CARD, BOARD]) expect(files.written.get(path)).toEndWith('\n\nAsk Ben\n');
    expect(await run(files, [TASK], '25')).toStrictEqual([]);
  });

  it('leave a copy when somebody wrote into them', async () => {
    const files = await older();
    const own = write(files, (note) => note.replace(/(\n# .*)/, '$1, says Ben'));

    expect(await run(files, [TASK], '24')).toEqual([copyOf(CARD), copyOf(BOARD)]);
    expect([CARD, BOARD].map((path) => files.written.get(copyOf(path)))).toEqual([...own]);
  });
});

describe('the notes of a plan that changed at the source', () => {
  it('are written over as before', async () => {
    for (const change of [{ title: 'Venue', percentComplete: 50, etag: 'e2' }, { bucketId: 'none' }]) {
      const files = await older();
      write(files, (note) => `${note}\nAsk Ben\n`);

      expect(await run(files, [{ ...TASK, ...change }], '24')).toStrictEqual([]);
      expect(files.written.get(BOARD)).not.toContain('Ask Ben');
    }
  });

  it('have the board written over when another card is new or gone', async () => {
    const other: PlanTask = { ...TASK, id: 't2', title: 'Food', etag: 'e9' };
    for (const [before, now] of [
      [[TASK], [TASK, other]],
      [[TASK, other], [TASK]],
    ] as const) {
      const files = createFilesFake();
      await run(
        files,
        before.map((one) => ({ ...one, ...EARLY })),
        '22'
      );
      write(files, (note) => `${note}\nAsk Ben\n`);

      expect(await run(files, now, '24')).toEqual([copyOf(CARD)]);
      expect(files.written.get(BOARD)).not.toContain('Ask Ben');
    }
  });

  it('are looked through when the name of a person is known at last, since nothing changed at the source', async () => {
    const files = await older({}, {});
    files.written.set(STATE, JSON.stringify(JSON.parse(files.written.get(STATE) ?? '', (key, value: unknown) => (['unnamed', 'names'].includes(key) ? undefined : value))));
    const untouched = createFilesFake({ texts: Object.fromEntries(files.written) });
    expect(await run(untouched, [TASK], '24')).toStrictEqual([]);
    expect([CARD, BOARD].map((path) => untouched.written.get(path)?.includes('u1'))).toEqual([false, false]);

    const own = write(files, (note) => `${note}\nAsk Ben\n`);
    expect(await run(files, [TASK], '24')).toEqual([copyOf(CARD), copyOf(BOARD)]);
    expect([CARD, BOARD].map((path) => files.written.get(copyOf(path)))).toEqual([...own]);
    expect(files.written.get(CARD)).toContain('Ana');
  });

  it('stay on a day on which the disk does not give the card, and the board keeps its words', async () => {
    for (const most of [Infinity, 1]) {
      const files = await older(EARLY, {});
      files.written.set(STATE, JSON.stringify(JSON.parse(files.written.get(STATE) ?? '', (key, value: unknown) => (['unnamed', 'names'].includes(key) ? undefined : value))));
      const own = write(files, (note) => `${note}\nAsk Ben\n`);

      await run(refusingReads(files, CARD, most), [TASK], '24');
      expect(files.written.get(CARD)).toBe(own[0] ?? '');
      expect([files.written.get(BOARD), files.written.get(copyOf(BOARD))]).toContain(own[1] ?? '');

      expect(await run(files, [TASK], '24')).toContain(copyOf(CARD));
      expect(files.written.get(copyOf(CARD))).toBe(own[0] ?? '');
      expect(files.written.get(CARD)).toContain('Ana');
    }
  });

  it('have the board looked through when it is drawn again although no card is written', async () => {
    // The state of this version: Microsoft did not find the person, whose name can be read now, or the time of the last run is lost.
    const starts: ReadonlyArray<readonly [Readonly<Record<string, string>>, (state: string) => string]> = [
      [{}, (state) => state],
      [{ u1: 'Ana' }, (state) => JSON.stringify({ ...JSON.parse(state), lastRun: '' })],
    ];
    for (const [names, change] of starts) {
      const files = await older({}, names);
      files.written.set(STATE, change(files.written.get(STATE) ?? ''));
      const untouched = createFilesFake({ texts: Object.fromEntries(files.written) });
      expect(await run(untouched, [TASK], '24')).toStrictEqual([]);
      expect(untouched.written.get(BOARD)).toContain('| Ana |');

      const own = write(files, (note) => `${note}\nAsk Ben\n`);
      expect(await run(files, [TASK], '24')).toEqual([copyOf(BOARD)]);
      expect(files.written.get(copyOf(BOARD))).toBe(own[1] ?? '');
      expect(files.written.get(BOARD)).toContain('| Ana |');
      expect(await run(files, [TASK], '25')).toStrictEqual([]);
    }
  });

  it('are named on no run that has nothing to write', async () => {
    const files = await older({});
    const own = write(files, (note) => `${note}\nAsk Ben\n`);

    expect(await run(files, [TASK], '24')).toStrictEqual([]);
    expect(files.written.get(CARD)).toBe(own[0] ?? '');
    expect(files.written.has(STATE)).toBe(true);
  });
});
