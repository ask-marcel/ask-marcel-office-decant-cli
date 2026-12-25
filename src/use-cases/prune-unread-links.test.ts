import { describe, expect, it } from 'bun:test';
import { emptyGroupState, serializeGroupState } from '../domain/group-state.ts';
import { emptySiteState, serializeSiteState } from '../domain/site-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { withFolders } from '../test-helpers/whole-copy-world.ts';
import { createListSyncedSources } from './list-synced-sources.ts';
import type { Files, FilesError } from './ports/files.ts';
import { createPrune } from './prune.ts';

const SITE = { id: 's1', name: 'Northwind', webUrl: 'https://tenant.sharepoint.com/sites/northwind' };
const NOTE = 'kb/SharePoint sites/Northwind/Documents/Budget.xlsx.md';
const GROUP = 'kb/Group inboxes/Sales/.sync-state.json';

// An old library file that a new thread of a group inbox links to.
const site = serializeSiteState({
  ...emptySiteState(SITE),
  drives: { d1: { name: 'Documents', pending: [], retry: {}, items: { a: { path: 'Budget.xlsx', cTag: 'c1', outputs: [NOTE], modified: '2026-09-01T09:00:00Z' } } } },
});
const thread = { folder: 't', conversationIds: ['c1'], file: 'threads/t/note.md', messageIds: ['p1'], lastMessage: '2026-12-01T09:00:00Z', attachments: [], inlineImages: [] };
const group = serializeGroupState({ ...emptyGroupState('g1', 'Sales'), threads: { t1: { ...thread, links: { 'd1:a': 'Budget.xlsx' } } } });

const copy = (inbox: string): FilesFake =>
  withFolders(
    createFilesFake({ texts: { 'kb/SharePoint sites/Northwind/.sync-state.json': site, [NOTE]: 'text', [GROUP]: inbox, 'kb/Group inboxes/Sales/threads/t/note.md': 'text' } })
  );

// Why the prune keeps or deletes the note of the library.
const why = async (disk: FilesFake, over: Partial<Files> = {}): Promise<unknown> => {
  const files = { ...disk, ...over };
  const logger = createLoggerFake();
  const done = await createPrune({
    files,
    disk: createPruneDiskFake(disk),
    logger,
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: createListSyncedSources({ files, logger, kbRoot: 'kb' }),
    owesDelete: async () => undefined,
  })({ days: 7, dryRun: false, skip: [], keepFolders: [], keepList: new Set() });
  const lines = done.ok ? done.value.filter(({ source }) => source === 'Northwind').flatMap((one) => one.lines) : [];
  return [lines.map((line) => line.why), disk.written.has(NOTE)];
};

const refused = (path: string): { readonly ok: false; readonly error: FilesError } => ({ ok: false, error: { kind: 'read-failed', path, message: 'EBUSY: locked' } });

const UNKNOWN = [['links not known'], true];

describe('a library note that a mail of a group inbox links to', () => {
  it('stays for that link', async () => {
    expect(await why(copy(group))).toEqual([['linked from Group inboxes/Sales/threads/t/note.md'], true]);
  });

  it('stays when the record of the group inbox is damaged', async () => {
    expect(await why(copy(group.slice(0, -40)))).toEqual(UNKNOWN);
  });

  it('stays when the disk refuses the record of the group inbox', async () => {
    const disk = copy(group);
    expect(await why(disk, { readText: async (path) => (path === GROUP ? refused(path) : disk.readText(path)) })).toEqual(UNKNOWN);
  });

  it('stays when the disk refuses the list of the group inboxes', async () => {
    const disk = copy(group);
    expect(await why(disk, { listDirectoryNames: async (path) => (path === 'kb/Group inboxes' ? refused(path) : disk.listDirectoryNames(path)) })).toEqual(UNKNOWN);
  });

  it('stays whichever look at the list of the copy the disk refuses', async () => {
    const lost: number[] = [];
    let looks = 1;
    for (let refusedLook = 1; refusedLook <= looks; refusedLook += 1) {
      const disk = copy(group);
      looks = 0;
      const listDirectoryNames: Files['listDirectoryNames'] = async (path) => {
        if (path === 'kb') looks += 1;
        return path === 'kb' && looks === refusedLook ? refused(path) : disk.listDirectoryNames(path);
      };
      await why(disk, { listDirectoryNames });
      if (!disk.written.has(NOTE)) lost.push(refusedLook);
    }
    expect(looks).toBeGreaterThan(1);
    expect(lost).toStrictEqual([]);
  });
});
