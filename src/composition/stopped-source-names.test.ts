import { describe, expect, it } from 'bun:test';
import type { PlanTask } from '../domain/planner.ts';
import { err } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { CHOSEN, DEALS, DENIED, SALES, liveFiles, rowsOf, run, update, worldOf } from '../test-helpers/first-copy-world.ts';
import type { World } from '../test-helpers/first-copy-world.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const reportOf = (files: FilesFake): string => files.written.get('kb/_sync-report.md') ?? '';

// A disk that takes what `refuses` lets through.
const diskRefusing = (refuses: (path: string) => boolean): FilesFake => {
  const files = liveFiles();
  return { ...files, writeText: async (path, text) => (refuses(path) ? err({ kind: 'write-failed', path, message: 'EIO' }) : files.writeText(path, text)) };
};

const WHEN = '2026-09-08T10:00:00Z';
const CARD: PlanTask = {
  ...{ id: 't', title: 'Budget', bucketId: 'b', orderHint: '1', percentComplete: 0, priority: 5, start: '', due: '', completed: '', created: WHEN },
  ...{ assigneeIds: [], labels: [], createdBy: 'Jane Doe', etag: 'e1' },
};

const runPlan = async (files: FilesFake, title: string, day: string, input: Partial<RunSyncInput>): Promise<void> => {
  const plan = { id: 'plan-1', title, groupId: 'group-1' };
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    ...{ files, logger: createLoggerFake(), prompt: createPromptFake(), clock: createClockFake(`${day}T08:00:00Z`) },
    runFolders: {
      appendText: async (path, text) => files.writeText(path, `${files.written.get(path) ?? ''}${text}`),
      removeFolder: async (folder) => {
        for (const path of [...files.written.keys()].filter((one) => one.startsWith(`${folder}/`))) files.written.delete(path);
        return { ok: true, value: undefined };
      },
    },
    plan: createPlanReaderFake({ plans: [plan], buckets: { [plan.id]: [{ id: 'b', name: 'To do', orderHint: '1' }] }, tasks: { [plan.id]: [CARD] } }),
  });
  await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false, ...input });
};

describe('a source that stopped and has a new name since', () => {
  it('has the item it gave up one time in the problem file, under the new name', async () => {
    let stateFails = false;
    const files = diskRefusing((path) => path.includes('Budget') || (stateFails && path.endsWith('/.sync-state.json')));
    await runPlan(files, 'Old title', '2026-09-09', { command: 'sync', planId: 'plan-1', since: 'all' });
    await runPlan(files, 'Old title', '2026-09-10', {});
    stateFails = true;
    await runPlan(files, 'New title', '2026-09-11', {});

    const rows = rowsOf(worldOf(files)).map(({ source, list, item }) => [source, list, item]);
    expect(rows.filter(([, , item]) => item === 'Budget')).toEqual([['New title', 'given-up', 'Budget']]);
    expect(rows.map(([source]) => source)).not.toContain('Old title');
  });
});

describe('a source of the first copy whose end could not be written in the list of what was chosen', () => {
  // The list takes what was chosen, and nothing more once a post was read.
  const worldRefusing = (also: string): World => {
    let read = false;
    return worldOf(
      diskRefusing((path) => {
        read ||= path.includes('First of');
        return path.includes('First of') || (read && (path === CHOSEN || path.endsWith(also)));
      })
    );
  };

  it('is still named in the report with what it could not get', async () => {
    const world = worldRefusing(CHOSEN);
    const ran = await run(world, { teamId: SALES.id }, ['all', 'all']);

    expect([ran.exit === 0, ran.message]).toEqual([false, `${CHOSEN} will not write: EIO`]);
    expect(ran.runs.map(({ source }) => source)).toEqual(['Sales']);
    expect(reportOf(world.files)).toContain('First of channel-1');
  });

  it('is named with what it saved too when it stopped itself', async () => {
    const world = worldRefusing('/.sync-state.json');
    const ran = await run(world, { teamId: SALES.id }, ['all', 'all']);

    expect(ran.message).toBe(`${CHOSEN} will not write: EIO`);
    expect(reportOf(world.files)).toContain('First of channel-1');
  });
});

describe('a last refusal, which is told one time only', () => {
  // The rows on disk at the last change of the list of what was chosen, on the third day of a refusal.
  const rowsAtTheEnd = async (refused: string, input: Partial<RunSyncInput>, error = DENIED): Promise<ReadonlyArray<ReadonlyArray<string>>> => {
    const files = liveFiles();
    let rows: ReturnType<typeof rowsOf> = [];
    const world = worldOf({
      ...files,
      writeText: async (path, text) => {
        if (path === CHOSEN) rows = rowsOf(world);
        return files.writeText(path, text);
      },
    });
    world.refused.set(refused, error);
    await run(world, input);
    for (const day of ['2026-10-13', '2026-10-14']) {
      world.day = day;
      await update(world);
    }
    return rows.map(({ source, list, item }) => [source, list, item]);
  };

  it.each([
    ['a channel', DEALS.id, { teamId: SALES.name }, ['Sales', 'no-access', 'Deals']],
    ['a whole source', 'calendar', { calendar: true }, ['Calendar', 'no-access', 'Calendar']],
    ['a group whose plans are not listed', 'plans of group-1', { every: ['plan'] }, ['Planner', 'no-access', 'North']],
  ] as const)('is on disk for %s before the list of what was chosen lets it go', async (_what, refused, input, row) => {
    expect(await rowsAtTheEnd(refused, input)).toEqual([[...row]]);
  });

  it('is on disk too when Microsoft does not find it', async () => {
    expect(await rowsAtTheEnd(DEALS.id, { teamId: SALES.name }, { kind: 'permanent', status: 404, message: 'Not found' })).toEqual([['Sales', 'given-up', 'Deals']]);
  });
});

describe('a run that stops after a list was refused for the last time', () => {
  type Seen = { readonly rows: ReadonlyArray<string>; readonly named: ReadonlyArray<string>; readonly message: string | undefined };
  type Stop = { readonly refused: ReadonlyArray<string>; readonly first: Partial<RunSyncInput>; readonly last: Partial<RunSyncInput>; readonly then?: (world: World) => void };

  // The third day of a refusal, one time as it is and then once for each write of the list of what was chosen that
  // can fail on it: what is in the problem file, and what the runs of the report name.
  const thirdDays = async ({ refused, first, last, then }: Stop): Promise<ReadonlyArray<Seen>> => {
    const seen: Seen[] = [];
    for (let failing = 0; ; failing += 1) {
      let [third, writes] = [false, 0];
      const world = worldOf(diskRefusing((path) => path === CHOSEN && third && (writes += 1) === failing));
      for (const key of refused) world.refused.set(key, DENIED);
      await run(world, first);
      world.day = '2026-10-13';
      await update(world);
      [third, world.day] = [true, '2026-10-14'];
      then?.(world);
      const { runs, message } = await run(world, last);
      if (writes < failing) return seen;
      const named = runs.flatMap(({ source, notes }) => [...notes.skipped, ...(notes.gaveUp ?? []), ...notes.failed].map(({ path }) => `${source}: ${path}`));
      seen.push({ rows: rowsOf(world).map(({ source, item }) => `${source}: ${item}`), named, message });
    }
  };
  const UPDATE: Partial<RunSyncInput> = { command: 'update', since: undefined };
  const PLANS: Partial<RunSyncInput> = { every: ['plan'] };
  const NOTEBOOKS: Partial<RunSyncInput> = { every: ['notebook'] };
  const BOTH: Partial<RunSyncInput> = { every: ['notebook', 'plan'] };

  it.each<[string, Stop, string]>([
    ['one group, in an update', { refused: ['plans of group-1'], first: PLANS, last: UPDATE }, 'Planner: North'],
    ['one site, in an update', { refused: ['notebooks of site-1'], first: NOTEBOOKS, last: UPDATE }, 'OneNote: Projects'],
    ['one site, chosen again before another list', { refused: ['notebooks of site-1'], first: BOTH, last: BOTH }, 'OneNote: Projects'],
  ])('has each row of the problem file in the report too: %s', async (_what, stop, name) => {
    const seen = await thirdDays(stop);

    expect(seen.length).toBeGreaterThan(1);
    expect(seen[0]?.rows).toContain(name);
    expect(seen.flatMap(({ rows, named }) => rows.filter((row) => !named.includes(row)))).toStrictEqual([]);
  });

  it('still says why a chosen name went when the list of what was chosen cannot be written after it', async () => {
    const seen = await thirdDays({ refused: ['plans'], first: { planId: 'Nothing' }, last: UPDATE, then: (world) => world.refused.delete('plans') });

    expect(seen.map(({ named }) => named)).toEqual([['Nothing: Nothing'], ['Nothing: Nothing'], ['Nothing: Nothing']]);
  });
});
