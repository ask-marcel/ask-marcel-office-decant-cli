import { describe, expect, it } from 'bun:test';
import { pickerView } from '../composition/picker-view.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { StepError } from './ports/step-error.ts';
import type { RunFiles } from './record-rows.ts';
import { createRunSync } from './run-sync.ts';

const unasked = async (): Promise<Result<never, StepError & { readonly kind: 'permanent' }>> =>
  err({ kind: 'permanent', step: 'asked', cause: 'permanent', message: 'not a source of this run' });

describe('the files of a run', () => {
  // Every source takes both the same way, so one stands for the others here.
  it('go to each source that runs, the one for the changes and the one for the problems', async () => {
    const handed: RunFiles[] = [];
    const files = { recordChanges: async () => ok(undefined), recordProblems: async () => ok(undefined) };
    const runSync = createRunSync({
      ...{ reader: createDriveReaderFake(), prompt: createPromptFake(), view: pickerView, logger: createLoggerFake() },
      ...{ syncSite: unasked, syncMailbox: unasked, syncGroup: unasked, syncTodo: unasked, syncTeam: unasked, syncCalendar: unasked, syncChats: unasked },
      ...{ syncNotebook: unasked, syncLists: unasked, syncPlan: unasked },
      syncPeople: async ({ recordChanges, recordProblems }) => {
        handed.push({ recordChanges, recordProblems });
        return unasked();
      },
      ...{ groups: { listGroups: unasked }, todo: { taskLists: unasked }, teams: { listTeams: unasked, listChannels: unasked }, notebooks: { listNotebooks: unasked } },
      ...{ plans: { listPlans: unasked, plan: unasked }, listSyncedSources: async () => ok([]), savedDrives: async () => [], savedChannels: async () => [] },
      ...{ savedNotebook: async () => undefined, savedPlan: async () => undefined, cachedSites: async () => undefined, rememberSites: async () => undefined },
      ...{ storedSince: async () => ok('all' as const), rememberSince: async () => undefined, today: () => '2026-11-17', writeGlobalReport: async () => undefined },
    });

    await runSync({ command: 'sync', people: true, driveIds: [], maxBytes: 1, concurrency: 1, dryRun: false, ...files });

    expect(handed).toEqual([files]);
  });
});
