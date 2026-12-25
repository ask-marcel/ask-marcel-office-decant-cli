import { describe, expect, it } from 'bun:test';
import type { PlanTask } from '../domain/planner.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf, killedAfter } from '../test-helpers/killed-files.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { Files } from '../use-cases/ports/files.ts';
import { createRepairs } from '../use-cases/repairs.ts';
import { withSteadyWrites } from '../use-cases/steady-files.ts';
import { createSyncPlan } from '../use-cases/sync-plan.ts';

const PLAN = { id: 'p1', title: 'Offsite', groupId: 'g1' };
const BOARD = 'kb/Planner/Offsite/_board.md';
const EARLY = '2026-12-18';
const RIGHT = '2026-12-19';

const taskOf = (id: string, title: string, completed: string): PlanTask => ({
  ...{ id, title, bucketId: 'b1', orderHint: id, percentComplete: 100, priority: 5, assigneeIds: [], labels: [], createdBy: 'Jane Doe', etag: 'e1' },
  ...{ start: '', due: completed, completed, created: '2026-12-01T09:00:00Z' },
});

const run = async (disk: Files, completed: string, day: string): Promise<void> => {
  const clock = createClockFake(`2026-12-${day}T10:00:00Z`);
  const repairs = createRepairs();
  const tasks = [taskOf('t1', 'Venue', completed), taskOf('t2', 'Food', completed)];
  const reader = createPlanReaderFake({ plans: [PLAN], buckets: { p1: [{ id: 'b1', name: 'To do', orderHint: '1' }] }, tasks: { p1: tasks } });
  const files = withSteadyWrites(disk, { clock, kbRoot: 'kb', repairs });
  const sync = createSyncPlan({ repairs, reader, files, clock, logger: createLoggerFake(), progress: createProgressFake(), kbRoot: 'kb' });
  await sync({ plan: PLAN, dryRun: false, concurrency: 1 });
};

// The run stops for good after so many writes.
const killed = async (disk: FilesFake, most: number, day: string): Promise<void> => run(killedAfter(disk, most).files, RIGHT, day).catch(() => undefined);

describe('the words of a person in the board and in two cards with a wrong day of version 0.3.0', () => {
  it('are there after two runs that were killed at any two writes, and a good one, which draws the board', async () => {
    const start = createFilesFake();
    await run(start, EARLY, '20');
    const notes = [...start.written.keys()].filter((path) => path === BOARD || path.includes('/To do/'));
    for (const path of notes) start.written.set(path, `${start.written.get(path) ?? ''}\nAsk Ben about ${path}\n`);
    const lost: string[] = [];
    // How many writes a run makes that nobody kills.
    const writes = killedAfter(copyOf(start), Infinity);
    await run(writes.files, RIGHT, '21');
    for (let first = 1; first <= writes.writes(); first += 1) {
      const once = copyOf(start);
      await killed(once, first, '21');
      for (let second = 1; second <= writes.writes(); second += 1) {
        const disk = copyOf(once);
        await killed(disk, second, '22');
        await run(disk, RIGHT, '23');
        const all = [...disk.written.values()].join('\n');
        lost.push(...notes.filter((path) => !all.includes(`Ask Ben about ${path}\n`)).map((path) => `${first}, ${second}: ${path}`));
        if (disk.written.get(BOARD)?.includes(EARLY) !== false) lost.push(`${first}, ${second}: an old board`);
      }
    }
    expect(writes.writes()).toBeGreaterThan(4);
    expect(notes).toHaveLength(3);
    expect(lost).toStrictEqual([]);
  }, 60_000);
});
