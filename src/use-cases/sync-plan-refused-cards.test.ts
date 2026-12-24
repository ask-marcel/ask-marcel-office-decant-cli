import { describe, expect, it } from 'bun:test';
import type { PlanTask } from '../domain/planner.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { withGivenUpAgain } from './given-up-again.ts';
import { createLastTries } from './last-tries.ts';
import { createSyncPlan } from './sync-plan.ts';
import type { SourceRun } from './sync-site.ts';

const PLAN = { id: 'plan-1', title: 'Offsite 2026', groupId: 'group-1' };
const STATE = 'kb/Planner/Offsite 2026/.sync-state.json';

const task = (id: string): PlanTask => ({
  ...{ id, title: `Card ${id}`, bucketId: 'b', orderHint: id, percentComplete: 0, priority: 5, start: '', due: '', completed: '', created: '2026-08-20T09:12:00Z' },
  ...{ assigneeIds: [], labels: [], createdBy: 'Jane Doe', etag: `W/"${id}"` },
});

type Ran = SourceRun & { readonly asked: ReadonlyArray<string>; readonly withoutWaits: number };

// One run of the plan at that moment: which cards it asked for, and how many of them with no wait.
const planRun = async (files: FilesFake, now: string, ids: ReadonlyArray<string>, refused: ReadonlyArray<string>): Promise<Ran> => {
  const reader = createPlanReaderFake({
    plans: [PLAN],
    buckets: { 'plan-1': [{ id: 'b', name: 'To do', orderHint: '1' }] },
    tasks: { 'plan-1': ids.map(task) },
    failDetailsOf: refused,
  });
  let withoutWaits = 0;
  const lastTries = createLastTries(async (work) => {
    withoutWaits += 1;
    return work();
  });
  const wired = { ...files, readText: withGivenUpAgain(files).readText };
  const deps = { reader, files: wired, clock: createClockFake(now), logger: createLoggerFake(), progress: createProgressFake(), kbRoot: 'kb', lastTries };
  const outcome = await createSyncPlan(deps)({ plan: PLAN, dryRun: false, concurrency: 1 });
  if (!outcome.ok) throw new Error(outcome.error.message);
  return { ...outcome.value, asked: reader.calls.flatMap((call) => (call.startsWith('details:') ? [call.slice('details:'.length)] : [])), withoutWaits };
};

const givenUp = async (ids: ReadonlyArray<string>, refused: ReadonlyArray<string>): Promise<FilesFake> => {
  const files = createFilesFake();
  for (const hour of ['06', '08', '10']) await planRun(files, `2026-09-12T${hour}:00:00Z`, ids, refused);
  return files;
};

const NAMED = [{ path: 'Card a', reason: 'Graph is busy' }];
const noteOf = (id: string): string => `kb/Planner/Offsite 2026/To do/Card ${id}.md`;

describe('a Planner card whose details were refused in three runs', () => {
  it('is not asked for again on the same day, and the other cards are', async () => {
    const files = await givenUp(['a', 'b'], ['a']);

    const later = await planRun(files, '2026-09-12T12:00:00Z', ['a', 'b'], ['a']);

    expect(later.asked).toEqual(['b']);
    expect(later.summary.failed).toBe(0);
    expect(later.notes.gaveUp).toBeUndefined();
    expect(later.notes.givenUp).toEqual(NAMED);
  });

  it('is asked for one time on the next day, with no wait, and named when it is refused again', async () => {
    const files = await givenUp(['a', 'b'], ['a']);

    const first = await planRun(files, '2026-09-13T06:00:00Z', ['a', 'b'], ['a']);
    const second = await planRun(files, '2026-09-13T08:00:00Z', ['a', 'b'], ['a']);

    expect(first.asked).toEqual(['b', 'a']);
    expect(first.withoutWaits).toBe(1);
    expect(first.summary.failed).toBe(1);
    expect(first.notes.gaveUp).toEqual(NAMED);
    expect(second.asked).toEqual(['b']);
    expect(second.summary.failed).toBe(0);
  });

  it('lands on the first day that it answers, and leaves the list of the refused', async () => {
    const files = await givenUp(['a', 'b'], ['a']);

    const read = await planRun(files, '2026-09-13T06:00:00Z', ['a', 'b'], []);

    expect(read.summary.converted).toBe(1);
    expect(files.written.has(noteOf('a'))).toBe(true);
    expect(JSON.parse(files.written.get(STATE) ?? '{}').retry).toBeUndefined();
  });

  // Three busy answers in a row end these tries: the card that waits longest is asked for first.
  it('does not keep a later card from its try: the next run goes on with the ones not asked for', async () => {
    const ids = ['a', 'b', 'c', 'd'];
    const files = await givenUp(ids, ids);

    const first = await planRun(files, '2026-09-13T06:00:00Z', ids, ['a', 'b', 'c']);
    const landedAtOnce = files.written.has(noteOf('d'));
    const nextDay = await planRun(files, '2026-09-14T06:00:00Z', ids, ['a', 'b', 'c']);

    expect(first.asked).toEqual(['a', 'b', 'c']);
    expect(first.summary.failed).toBe(3);
    expect(landedAtOnce).toBe(false);
    expect(nextDay.asked[0]).toBe('d');
    expect(files.written.has(noteOf('d'))).toBe(true);
  });

  it('that version 0.3.0 gave up is asked for by the first run', async () => {
    const files = await givenUp(['a'], ['a']);
    const state = JSON.parse(files.written.get(STATE) ?? '{}') as { readonly retry: Readonly<Record<string, object>> };
    files.written.set(STATE, JSON.stringify({ ...state, retry: { a: { ...state.retry['a'], asked: undefined } } }));

    const read = await planRun(files, '2026-09-12T12:00:00Z', ['a'], []);

    expect(read.asked).toEqual(['a']);
    expect(files.written.has(noteOf('a'))).toBe(true);
  });

  it('keeps its line on the board while no run asks for it', async () => {
    const files = await givenUp(['a', 'b'], ['a']);

    await planRun(files, '2026-09-12T12:00:00Z', ['a', 'b', 'c'], ['a']);

    expect(files.written.get('kb/Planner/Offsite 2026/_board.md')).toContain('Card a');
  });
});
