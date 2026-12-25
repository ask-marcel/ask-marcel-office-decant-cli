import { describe, expect, it } from 'bun:test';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import { emptySiteState, serializeSiteState } from '../domain/site-state.ts';
import { err, ok } from '../domain/result.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';

const SITE = { id: 's1', name: 'Northwind', webUrl: 'https://tenant.sharepoint.com/sites/northwind' };
const ROOT = 'kb/SharePoint sites/Northwind';
const NOTE = `${ROOT}/Documents/Budget.xlsx.md`;
const SITE_STATE = `${ROOT}/.sync-state.json`;
const MAIL_STATE = 'kb/Mailbox/.sync-state.json';
const SOURCES: ReadonlyArray<SyncedSource> = [
  { kind: 'site', ...SITE, lastRun: '', fileCount: 0 },
  { kind: 'mailbox', id: 'me', name: 'Mailbox', lastRun: '', fileCount: 0 },
];

const OLD = serializeSiteState({
  ...emptySiteState(SITE),
  drives: { d1: { name: 'Documents', pending: [], retry: {}, items: { a: { path: 'Budget.xlsx', cTag: 'c1', outputs: [NOTE], modified: '2026-09-01T09:00:00Z' } } } },
});

const prune = async (files: FilesFake): Promise<ReadonlyArray<unknown>> => {
  const logger = createLoggerFake();
  await createPrune({
    files,
    disk: createPruneDiskFake(files),
    logger,
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok(SOURCES),
    owesDelete: async () => undefined,
  })({ days: 7, dryRun: false, skip: [], keepFolders: [], keepList: new Set(), recordChanges: async () => ok(undefined) });
  return logger.calls.filter((call) => call.event === 'prune.state-unusable').map((call) => call.meta);
};

describe('a prune of a source whose state', () => {
  it('the disk will not read deletes nothing of it, leaves the state as it is, and is logged', async () => {
    const disk = createFilesFake({ texts: { [SITE_STATE]: OLD, [NOTE]: 'a note', [MAIL_STATE]: serializeMailboxState(emptyMailboxState()) } });
    const locked: FilesFake = {
      ...disk,
      readText: async (path) => (path.endsWith('.sync-state.json') ? err({ kind: 'read-failed', path, message: 'EBUSY' }) : disk.readText(path)),
    };

    expect(await prune(locked)).toEqual(
      expect.arrayContaining([
        { path: MAIL_STATE, cause: 'read-failed' },
        { path: 'Northwind', cause: 'read-failed' },
      ])
    );
    expect([disk.written.get(SITE_STATE), disk.written.get(NOTE)]).toEqual([OLD, 'a note']);

    await prune(disk);
    expect(disk.written.has(NOTE)).toBe(false);
  });

  it('is not there is nothing to log', async () => {
    expect(await prune(createFilesFake())).toStrictEqual([]);
  });

  it('is cut deletes nothing of it and leaves the state as it is', async () => {
    const cut = OLD.slice(0, OLD.length / 2);
    const disk = createFilesFake({ texts: { [SITE_STATE]: cut, [NOTE]: 'a note' } });
    await prune(disk);

    expect([disk.written.get(SITE_STATE), disk.written.get(NOTE)]).toEqual([cut, 'a note']);
  });
});
