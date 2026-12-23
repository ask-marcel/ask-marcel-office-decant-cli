import { describe, expect, it } from 'bun:test';
import { exitCodeOf } from '../composition/exit-code.ts';
import { pickerView } from '../composition/picker-view.ts';
import { NO_ACCESS_REASON } from '../domain/report.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createOpenChangeLog } from './change-log.ts';
import { createWriteProblemFile } from './problem-file.ts';
import type { RunFailure } from './run-sync.ts';
import type { SourceRun } from './sync-site.ts';
import { createUpdateWhenStale } from './update-when-stale.ts';

const NOW = '2026-11-12T07:00:00.000Z';

// A run that left a shared file in place, because you cannot open it, and that failed on nothing.
const REFUSED_FILE: SourceRun = {
  id: 'chats',
  kind: 'chats',
  source: 'Chats',
  summary: { converted: 1, moved: 0, archived: 0, skipped: 1, failed: 0, queued: 0 },
  notes: { skipped: [{ path: 'Budget review: Budget.xlsx', reason: NO_ACCESS_REASON }], failed: [], givenUp: [], archived: [] },
};
const CLEAN: SourceRun = { ...REFUSED_FILE, notes: { skipped: [], failed: [], givenUp: [], archived: [] } };

type Ended = { readonly outcome: Result<ReadonlyArray<SourceRun>, RunFailure>; readonly lastRun: string | undefined };

// An update on a disk that takes every file but the problem file.
const update = async (synced: Result<ReadonlyArray<SourceRun>, RunFailure>, dryRun = false): Promise<Ended> => {
  const files = createFilesFake({ directories: { 'kb/_runs': [] }, failWritesMatching: 'problems.jsonl' });
  const logger = createLoggerFake();
  const outcome = await createUpdateWhenStale({
    runSync: async () => synced,
    files,
    clock: createClockFake(NOW),
    logger,
    prompt: createPromptFake(),
    view: pickerView,
    kbRoot: 'kb',
    openChangeLog: createOpenChangeLog({ appendText: async () => ok(undefined), files, removeFolder: async () => ok(undefined), logger, kbRoot: 'kb' }),
    writeProblems: createWriteProblemFile({ files, logger, kbRoot: 'kb' }),
  })({ command: 'update', driveIds: [], maxBytes: 1, concurrency: 4, dryRun });
  return { outcome, lastRun: files.written.get('kb/.last-update.json') };
};

describe('a run whose problem file could not be written', () => {
  // The change file is whole, so the run is the last run all the same.
  it('ends as one that finished with a failure, not as a clean one, and is still the last run', async () => {
    const { outcome, lastRun } = await update(ok([REFUSED_FILE]));

    expect(exitCodeOf(outcome)).toBe(3);
    expect(outcome.ok && outcome.value.map((run) => [run.id, run.summary.failed])).toEqual([
      ['chats', 0],
      ['problems', 1],
    ]);
    expect(lastRun).toContain(`"last_run": "${NOW}"`);
  });

  it('stays a run that stopped, with its own cause, when it stopped', async () => {
    const stopped = err({ step: 'listFolders', cause: 'auth', message: 'sign in again', ran: [REFUSED_FILE] });

    expect((await update(stopped)).outcome).toEqual(stopped);
  });

  it('ends clean when there was no problem to write, and so does a dry run', async () => {
    expect(exitCodeOf((await update(ok([CLEAN]))).outcome)).toBe(0);
    expect(exitCodeOf((await update(ok([REFUSED_FILE]), true)).outcome)).toBe(0);
  });
});
