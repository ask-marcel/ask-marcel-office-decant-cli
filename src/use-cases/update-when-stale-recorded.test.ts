import { describe, expect, it } from 'bun:test';
import { pickerView } from '../composition/picker-view.ts';
import { err, ok } from '../domain/result.ts';
import type { FilesError } from './ports/files.ts';
import type { Result } from '../domain/result.ts';
import { NO_ACCESS_REASON } from '../domain/report.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createOpenChangeLog } from './change-log.ts';
import { createWriteProblemFile } from './problem-file.ts';
import { createOpenProblemLog } from './problem-log.ts';
import type { RunSync, RunSyncInput } from './run-sync.ts';
import type { SourceRun } from './sync-site.ts';
import { createUpdateWhenStale } from './update-when-stale.ts';

const NOW = '2026-11-12T07:00:00.000Z';
const PROBLEMS = 'kb/_runs/2026-11-12T07-00-00.000Z/problems.jsonl';
const LAST_UPDATE = 'kb/.last-update.json';

const run = (item: string, reason: string): SourceRun => ({
  ...{ id: 'chats', kind: 'chats', source: 'Chats', summary: { converted: 1, moved: 0, archived: 0, skipped: 1, failed: 0, queued: 0 } },
  notes: { skipped: reason === NO_ACCESS_REASON ? [{ path: item, reason }] : [], failed: reason === NO_ACCESS_REASON ? [] : [{ path: item, reason }], givenUp: [], archived: [] },
});
const REFUSED = run('Budget.xlsx', NO_ACCESS_REASON);
const BUSY = run('Plan.docx', 'transient: timeout');

// A run that records what it saved, then ends as `end` says.
const recording = (saved: SourceRun, end: Awaited<ReturnType<RunSync>>): RunSync => {
  const sync: RunSync = async (input) => {
    await input.recordProblems?.(saved);
    return end;
  };
  return sync;
};

const update = async (
  runSync: RunSync,
  files: FilesFake,
  over: Partial<RunSyncInput> = {},
  at = NOW
): Promise<{ readonly said: ReadonlyArray<string>; readonly items: ReadonlyArray<string> }> => {
  const logger = createLoggerFake();
  const prompt = createPromptFake();
  const appendText = async (path: string, text: string): Promise<Result<void, FilesError>> => {
    files.written.set(path, (files.written.get(path) ?? '') + text);
    return ok(undefined);
  };
  await createUpdateWhenStale({
    ...{ runSync, files, clock: createClockFake(at), logger, prompt, view: pickerView, kbRoot: 'kb' },
    openChangeLog: createOpenChangeLog({ appendText, files, removeFolder: async () => ok(undefined), logger, kbRoot: 'kb' }),
    openProblemLog: createOpenProblemLog({ appendText, kbRoot: 'kb' }),
    writeProblems: createWriteProblemFile({ files, logger, kbRoot: 'kb' }),
  })({ command: 'update', driveIds: [], maxBytes: 1, concurrency: 1, dryRun: false, ...over });
  const lines = (files.written.get(PROBLEMS) ?? '').split('\n').filter((line) => line !== '');
  return {
    said: prompt.shown.flatMap((text) => text.split('\n')).filter((line) => line.startsWith('problems: ')),
    items: lines.map((line) => (JSON.parse(line) as { item: string }).item),
  };
};

const markOf = (files: FilesFake): unknown => (JSON.parse(files.written.get(LAST_UPDATE) ?? '{}') as { problems?: unknown }).problems;

describe('a run whose sources record their problems as they go', () => {
  it('names what a source saved before the run stopped, and shows the file', async () => {
    const { said, items } = await update(recording(REFUSED, err({ step: 'saveState', cause: 'write-failed', message: 'disk full' })), createFilesFake());

    expect(items).toEqual(['Budget.xlsx']);
    expect(said).toHaveLength(1);
  });

  it('gives a recorded row one time, and adds the rows that no source recorded', async () => {
    const { items } = await update(recording(REFUSED, ok([REFUSED, BUSY])), createFilesFake());

    expect(items).toEqual(['Budget.xlsx', 'Plan.docx']);
  });

  it('writes the file no second time when the sources recorded all of it', async () => {
    const files = createFilesFake();
    const { items, said } = await update(recording(REFUSED, ok([REFUSED])), files);

    expect(items).toEqual(['Budget.xlsx']);
    expect(said).toHaveLength(1);
    expect(files.writeLog).not.toContain(PROBLEMS);
  });
});

describe('the mark of a problem file that is not whole', () => {
  const fullDisk = (): FilesFake => createFilesFake({ failWritesMatching: 'problems.jsonl' });
  const busy: RunSync = async () => ok([BUSY]);
  const clean: RunSync = async () => ok([{ ...BUSY, notes: { ...BUSY.notes, failed: [] } }]);

  it('stands in the last update when a full update could not write its rows', async () => {
    const files = fullDisk();
    await update(busy, files);

    expect(markOf(files)).toBe('unwritten');
  });

  it('is not there when the file is written, or when there was nothing to write', async () => {
    const files = createFilesFake();
    await update(busy, files);

    expect(files.written.get(LAST_UPDATE)).not.toContain('problems');

    await update(clean, files);

    expect(files.written.get(LAST_UPDATE)).not.toContain('problems');
  });

  it('stays through a run of one source and goes with the next full update', async () => {
    const files = fullDisk();
    await update(busy, files);
    await update(clean, files, { command: 'sync', mailbox: true }, '2026-11-12T08:00:00.000Z');

    expect(JSON.parse(files.written.get(LAST_UPDATE) ?? '')).toEqual({ at: NOW, last_run: '2026-11-12T08:00:00.000Z', problems: 'unwritten' });

    await update(clean, files);

    expect(markOf(files)).toBeUndefined();
  });

  it('is not set by a run of one source', async () => {
    const files = fullDisk();
    await update(busy, files, { command: 'sync', mailbox: true });

    expect(files.written.has(LAST_UPDATE)).toBe(true);
    expect(markOf(files)).toBeUndefined();
  });
});
