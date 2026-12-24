import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { PlanTask } from '../domain/planner.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createSyncPlan } from './sync-plan.ts';

// Before 0.4.0, a person without a name was shown by id, also when Microsoft 365 gave a mail address.

const PLAN = { id: 'plan-1', title: 'Offsite 2026', groupId: 'group-1' };
const ROOT = 'kb/Planner/Offsite 2026';
const STATE = `${ROOT}/.sync-state.json`;
const BOARD = `${ROOT}/_board.md`;
const VENUE = `${ROOT}/To do/Book the venue.md`;
const SAM = 'u-sam';
const MAIL = 'sam@example.com';

const CARD: PlanTask = {
  ...{ id: 't-venue', title: 'Book the venue', bucketId: 'b-todo', orderHint: '1', percentComplete: 0, priority: 5 },
  ...{ start: '', due: '', completed: '', created: '', assigneeIds: [SAM], labels: [], createdBy: 'Jane Doe', etag: 'W/"t-1"' },
};

type Ran = { readonly written: ReadonlyArray<string>; readonly rows: ReadonlyArray<Change> };

// One run in which Sam is called `name`: which of the card and the board it wrote, and its rows.
const run = async (files: FilesFake, name: string): Promise<Ran> => {
  const rows: Change[] = [];
  const before = files.writeLog.length;
  const reader = createPlanReaderFake({ buckets: { [PLAN.id]: [{ id: 'b-todo', name: 'To do', orderHint: '1' }] }, tasks: { [PLAN.id]: [CARD] }, names: { [SAM]: name } });
  const syncPlan = createSyncPlan({ reader, files, clock: createClockFake('2026-09-12T14:00:00Z'), logger: createLoggerFake(), progress: createProgressFake(), kbRoot: 'kb' });
  const recordChanges = async (changes: ReadonlyArray<Change>): Promise<Result<void, never>> => {
    rows.push(...changes);
    return ok(undefined);
  };
  await syncPlan({ plan: PLAN, dryRun: false, concurrency: 4, recordChanges });
  return { written: files.writeLog.slice(before).filter((path) => path === VENUE || path === BOARD), rows };
};

// The state as version 0.3.0 left it: it kept no names.
const asVersion030 = async (files: FilesFake): Promise<void> => {
  const state = JSON.parse(files.written.get(STATE) ?? '{}') as Record<string, unknown>;
  await files.writeText(STATE, JSON.stringify({ ...state, names: undefined }));
};

const NOTHING: Ran = { written: [], rows: [] };

describe('a person on a card who was shown by id and has a mail address', () => {
  it('gets it on the board one time, and then nothing is written any more', async () => {
    const files = createFilesFake();
    await run(files, SAM);
    expect(files.written.get(BOARD)).toContain(`| ${SAM} |`);

    expect(await run(files, MAIL)).toEqual({ written: [BOARD], rows: [] });
    expect(files.written.get(BOARD)).toContain(`| ${MAIL} |`);
    for (let again = 0; again < 2; again += 1) expect(await run(files, MAIL)).toEqual(NOTHING);
  });

  it('gets it on the card and on the board one time after an update from 0.3.0, with no row', async () => {
    const files = createFilesFake();
    await run(files, SAM);
    await asVersion030(files);

    expect(await run(files, MAIL)).toEqual({ written: [VENUE, BOARD], rows: [] });
    expect(files.written.get(VENUE)).toContain(`assigned_to:\n  - ${MAIL}\n`);
    expect(files.written.get(BOARD)).toContain(`| ${MAIL} |`);
    for (let again = 0; again < 2; again += 1) expect(await run(files, MAIL)).toEqual(NOTHING);
  });
});
