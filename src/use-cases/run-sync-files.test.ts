import { describe, expect, it } from 'bun:test';
import { pickerView } from '../composition/picker-view.ts';
import { NO_ACCESS_REASON } from '../domain/report.ts';
import type { ReportEntry } from '../domain/report.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { StepError } from './ports/step-error.ts';
import type { RunFiles } from './record-rows.ts';
import { createRunSync } from './run-sync.ts';
import type { RunSyncInput } from './run-sync.ts';
import type { SourceRun } from './sync-site.ts';

type Refused = Result<never, StepError & { readonly kind: 'permanent' }>;
const unasked = async (): Promise<Refused> => err({ kind: 'permanent', step: 'asked', cause: 'permanent', message: 'not a source of this run' });

const REFUSED: ReportEntry = { path: 'Budget.xlsx', reason: NO_ACCESS_REASON };
const GIVEN_UP: ReportEntry = { path: 'Jane Doe', reason: 'write-failed: locked' };
const NOTES = { skipped: [REFUSED], failed: [], givenUp: [], archived: [], gaveUp: [GIVEN_UP] };
const FULL: StepError = { step: 'saveState', cause: 'write-failed', message: 'disk full' };

type Source = (files: RunFiles) => Promise<Result<SourceRun, StepError>>;
type Ran = { readonly outcome: Awaited<ReturnType<ReturnType<typeof createRunSync>>>; readonly reported: ReadonlyArray<SourceRun>; readonly stopped?: string };

// A run in which the people are the only source, played by `people`.
const run = async (people: Source, over: Partial<RunSyncInput> = {}): Promise<Ran> => {
  let report: { ran: ReadonlyArray<SourceRun>; stopped?: string } = { ran: [] };
  const runSync = createRunSync({
    ...{ reader: createDriveReaderFake(), prompt: createPromptFake(), view: pickerView, logger: createLoggerFake(), syncPeople: people },
    ...{ syncSite: unasked, syncMailbox: unasked, syncGroup: unasked, syncTodo: unasked, syncTeam: unasked, syncCalendar: unasked, syncChats: unasked },
    ...{ syncNotebook: unasked, syncLists: unasked, syncPlan: unasked },
    ...{ groups: { listGroups: unasked }, todo: { taskLists: unasked }, teams: { listTeams: unasked, listChannels: unasked }, notebooks: { listNotebooks: unasked } },
    ...{ plans: { listPlans: unasked, plan: unasked }, savedDrives: async () => [], savedChannels: async () => [] },
    listSyncedSources: async () => ok([{ kind: 'people', id: 'people', name: 'People', lastRun: '', fileCount: 0 }]),
    ...{ savedNotebook: async () => undefined, savedPlan: async () => undefined, cachedSites: async () => undefined, rememberSites: async () => undefined },
    ...{ storedSince: async () => ok('all' as const), rememberSince: async () => undefined, today: () => '2026-11-17' },
    writeGlobalReport: async (input) => {
      report = input;
      return undefined;
    },
  });
  const outcome = await runSync({ command: 'sync', people: true, driveIds: [], maxBytes: 1, concurrency: 1, dryRun: false, ...over });
  return { outcome, reported: report.ran, stopped: report.stopped };
};

// It saves two items it could not get, then the disk is full.
const stopsPartWay: Source = async ({ recordProblems }) => {
  await recordProblems?.({ kind: 'people', source: 'People', notes: NOTES });
  return err(FULL);
};

describe('the files of a run', () => {
  // Every source takes both the same way, so one stands for the others here.
  it('go to each source that runs, the one for the changes and the one for the problems', async () => {
    const seen: string[] = [];
    await run(
      async ({ recordChanges, recordProblems }) => {
        await recordChanges?.([]);
        await recordProblems?.({ kind: 'people', source: 'People', notes: NOTES });
        return unasked();
      },
      {
        recordChanges: async () => {
          seen.push('changes');
          return ok(undefined);
        },
        recordProblems: async ({ notes }) => {
          seen.push(...notes.skipped.map((entry) => entry.path));
          return ok(undefined);
        },
      }
    );

    expect(seen).toEqual(['changes', 'Budget.xlsx']);
  });
});

describe('the report of a run whose source stopped part way', () => {
  it('names what the source saved before it stopped, and where the run stopped', async () => {
    const { outcome, reported, stopped } = await run(stopsPartWay);

    expect(outcome.ok).toBe(false);
    expect(stopped).toBe('saveState: disk full');
    expect(reported.map(({ source, summary }) => [source, summary.skipped, summary.failed])).toEqual([['People', 1, 1]]);
    expect(reported[0]?.notes).toMatchObject({ skipped: [REFUSED], failed: [], givenUp: [GIVEN_UP] });
  });

  it('names it beside the failure of the source when an update goes on after it', async () => {
    const { outcome, reported } = await run(stopsPartWay, { command: 'update' });

    expect(outcome.ok).toBe(true);
    expect(reported.map(({ id, source, summary }) => [id, source, summary.skipped, summary.failed])).toEqual([['people', 'People', 1, 2]]);
    expect(reported[0]?.notes).toMatchObject({ skipped: [REFUSED], failed: [{ path: 'People', reason: 'failed at saveState: disk full' }], givenUp: [GIVEN_UP] });
  });

  it('names an item one time when the source has it in both of its lists', async () => {
    const { reported } = await run(async ({ recordProblems }) => {
      await recordProblems?.({ kind: 'people', source: 'People', notes: { ...NOTES, givenUp: [{ ...GIVEN_UP, reason: 'older' }, { ...GIVEN_UP }] } });
      return err(FULL);
    });

    expect(reported[0]?.notes.givenUp).toEqual([{ ...GIVEN_UP, reason: 'older' }, GIVEN_UP]);
  });

  it('names nothing that the disk refused to take', async () => {
    const { reported } = await run(stopsPartWay, { recordProblems: async () => err(FULL) });

    expect(reported).toStrictEqual([]);
  });
});
