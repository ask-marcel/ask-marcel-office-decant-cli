import { ok } from '../domain/result.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import type { Reach } from '../domain/sync-window.ts';
import { createPrune } from '../use-cases/prune.ts';
import type { FilesFake } from './files-fake.ts';
import { createLoggerFake } from './logger-fake.ts';
import { createPruneDiskFake } from './prune-disk-fake.ts';

// A prune of a copy on the 2nd of December 2026 with 7 days left: what is older than the 25th of November goes.
// `kept` is the first day that the copy keeps then.
export const pruneCopy = async (files: FilesFake, sources: ReadonlyArray<Pick<SyncedSource, 'kind' | 'id' | 'name' | 'webUrl'>> = [], kept?: Reach): Promise<void> => {
  const prune = createPrune({
    files,
    disk: createPruneDiskFake(files),
    logger: createLoggerFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok(sources.map((source) => ({ ...source, lastRun: '', fileCount: 0 }))),
    owesDelete: async () => undefined,
    storedSince: async () => ok(kept),
  });
  const done = await prune({ days: 7, dryRun: false, skip: [], keepFolders: [], keepList: new Set(), recordChanges: async () => ok(undefined) });
  if (!done.ok) throw new Error(done.error.message);
};
