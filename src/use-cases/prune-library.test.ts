import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { idHash } from '../domain/kb-path.ts';
import type { PruneKind } from '../domain/prune-settings.ts';
import { ok } from '../domain/result.ts';
import { emptySiteState, serializeSiteState } from '../domain/site-state.ts';
import type { SiteState } from '../domain/site-state.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import type { ManifestEntry } from '../domain/worklist.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import type { PruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';

const SITE = { id: 's1', name: 'Northwind', webUrl: 'https://tenant.sharepoint.com/sites/northwind' };
const ROOT = 'kb/SharePoint sites/Northwind';
const STATE = `${ROOT}/.sync-state.json`;
const LIBRARY = `${ROOT}/Documents`;
const sources: ReadonlyArray<SyncedSource> = [{ kind: 'site', ...SITE, lastRun: '', fileCount: 0 }];

const entry = (name: string, modified: string): ManifestEntry => ({ path: name, cTag: 'c1', outputs: [`${LIBRARY}/${name}`, `${LIBRARY}/${name}.md`], modified });

// A library with two old files and a new one.
const site: SiteState = {
  ...emptySiteState(SITE),
  drives: {
    d1: {
      name: 'Documents',
      pending: [],
      retry: {},
      items: { a: entry('Budget.xlsx', '2026-09-01T09:00:00Z'), c: entry('Costs.xlsx', '2026-09-02T09:00:00Z'), b: entry('Plan.docx', '2026-12-01T09:00:00Z') },
    },
  },
};

const storeOf = (more: Readonly<Record<string, string>> = {}, failWrites?: string): FilesFake => {
  const outputs = Object.values(site.drives['d1']?.items ?? {}).flatMap((one) => one.outputs);
  return createFilesFake({
    texts: {
      [STATE]: serializeSiteState(site),
      [`${LIBRARY}/_index.md`]: '# Documents\n',
      ...Object.fromEntries(outputs.map((path) => [path, 'text'])),
      ...more,
    },
    failWritesMatching: failWrites,
  });
};

type Pruned = {
  readonly rows: ReadonlyArray<Change>;
  readonly lines: ReadonlyArray<unknown>;
  readonly names: ReadonlyArray<string>;
  readonly disk: PruneDiskFake;
  readonly logger: LoggerFake;
};

type Options = { readonly dryRun?: boolean; readonly skip?: ReadonlyArray<PruneKind>; readonly sources?: ReadonlyArray<SyncedSource> };

const prune = async (files: FilesFake, options: Options = {}): Promise<Pruned> => {
  const rows: Change[] = [];
  const disk = createPruneDiskFake(files);
  const logger = createLoggerFake();
  const outcome = await createPrune({
    files,
    disk,
    logger,
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok(options.sources ?? sources),
    owesDelete: async () => undefined,
  })({
    days: 7,
    dryRun: options.dryRun ?? false,
    skip: options.skip ?? [],
    keepFolders: [],
    keepList: new Set(),
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  const done = outcome.ok ? outcome.value : [];
  return {
    rows,
    lines: done.filter((source) => source.source === 'Northwind').flatMap((source) => source.lines),
    names: done.filter((source) => source.pruned > 0).map((source) => source.source),
    disk,
    logger,
  };
};

describe('pruning a library', () => {
  it('an old file goes with its outputs, one row says so, the state keeps the mark, and the page of the library loses its line', async () => {
    const files = storeOf();
    const { rows } = await prune(files);
    const saved = JSON.parse(files.written.get(STATE) ?? '{}');

    expect([`${LIBRARY}/Budget.xlsx`, `${LIBRARY}/Budget.xlsx.md`, `${LIBRARY}/Plan.docx.md`].map((path) => files.written.has(path))).toStrictEqual([false, false, true]);
    expect(rows.map((row) => [row.sourceKind, row.source, row.key, row.kind, row.path])).toEqual([
      ['site', 'Northwind', 'a', 'pruned', 'SharePoint sites/Northwind/Documents/Budget.xlsx.md'],
      ['site', 'Northwind', 'c', 'pruned', 'SharePoint sites/Northwind/Documents/Costs.xlsx.md'],
    ]);
    expect(Object.keys(saved.drives.d1.items)).toStrictEqual(['b']);
    expect([saved.prunedBefore, saved.pruneOwed]).toStrictEqual(['2026-11-25', undefined]);
    expect(files.written.get(`${LIBRARY}/_index.md`)).toContain('Plan.docx');
    expect(files.written.get(`${LIBRARY}/_index.md`)).not.toContain('Budget.xlsx');
  });

  it('an old Word file goes with its original and its note, one that has a note only goes too, and one row says so for each', async () => {
    const old = { path: 'Notes.docx', cTag: 'c1', outputs: [`${LIBRARY}/Notes.docx.md`], modified: '2026-09-01T09:00:00Z' };
    const words: SiteState = { ...site, drives: { d1: { name: 'Documents', pending: [], retry: {}, items: { a: entry('Report.docx', '2026-09-01T09:00:00Z'), b: old } } } };
    const files = storeOf({ [STATE]: serializeSiteState(words), [`${LIBRARY}/Report.docx`]: 'file', [`${LIBRARY}/Report.docx.md`]: 'text', [`${LIBRARY}/Notes.docx.md`]: 'text' });
    const { rows, disk } = await prune(files);

    expect([...disk.removed].toSorted(compareText)).toEqual([`${LIBRARY}/Notes.docx.md`, `${LIBRARY}/Report.docx`, `${LIBRARY}/Report.docx.md`]);
    expect(rows.map((row) => row.key)).toEqual(['a', 'b']);
  });

  it('a dry run deletes nothing, writes no row and leaves the state as it was', async () => {
    const files = storeOf();
    const before = new Map(files.written);
    const { rows, lines } = await prune(files, { dryRun: true });

    expect(files.written).toEqual(before);
    expect(rows).toStrictEqual([]);
    expect(lines.map((line) => (line as { readonly action: string }).action)).toStrictEqual(['prune', 'prune']);
  });
});

describe('the libraries a prune reaches', () => {
  it('a prune killed after its state save leaves the files owed, and the next prune deletes them, but not a file an item holds again', async () => {
    const other = {
      name: 'Archive',
      pending: [],
      retry: {},
      items: { e: { path: 'Old.docx', cTag: 'c1', outputs: [`${ROOT}/Archive/Old.docx.md`], modified: '2026-12-01T09:00:00Z' } },
    };
    const left: SiteState = {
      ...site,
      drives: {
        d1: { name: 'Documents', pending: [], retry: {}, items: { b: entry('Plan.docx', '2026-12-01T09:00:00Z'), d: entry('Notes.docx', '2026-12-01T10:00:00Z') } },
        d2: other,
      },
      prunedBefore: '2026-11-25',
      pruneOwed: [`${LIBRARY}/Budget.xlsx.md`, `${LIBRARY}/Plan.docx.md`],
    };
    const files = createFilesFake({ texts: { [STATE]: serializeSiteState(left), [`${LIBRARY}/Budget.xlsx.md`]: 'text', [`${LIBRARY}/Plan.docx.md`]: 'text' } });
    const { disk, rows } = await prune(files);

    expect(disk.removed).toStrictEqual([`${LIBRARY}/Budget.xlsx.md`]);
    expect(files.written.get(`${LIBRARY}/Plan.docx.md`)).toBe('text');
    expect(rows).toHaveLength(0);
    expect(JSON.parse(files.written.get(STATE) ?? '{}').pruneOwed).toBeUndefined();
  });

  it('the second site of a name is pruned in its own folder while the record of the first says nothing', async () => {
    const own = `${ROOT}-${idHash('s2').slice(0, 8)}`;
    const files = storeOf({ [STATE]: '' });
    const second = serializeSiteState({ ...site, source: { ...site.source, id: 's2' } }).replaceAll(ROOT, own);
    for (const [path, text] of [[`${own}/.sync-state.json`, second], ...[...files.written].filter(([one]) => one !== STATE).map(([one, held]) => [one.replace(ROOT, own), held])])
      files.written.set(path ?? '', text ?? '');
    await prune(files, { sources: [{ kind: 'site', ...SITE, id: 's2', lastRun: '', fileCount: 0 }] });
    expect([ROOT, own].map((root) => files.written.has(`${root}/Documents/Budget.xlsx.md`))).toEqual([true, false]);
    expect(files.written.get(STATE)).toBe('');
  });

  it('a Loop workspace is pruned as loop and a site as site: each skip leaves out only its own kind', async () => {
    const loop = { id: 's2', name: 'Roadmap', webUrl: 'https://tenant.sharepoint.com/contentstorage/CSP_roadmap' };
    const loopRoot = 'kb/Loop workspaces/Roadmap';
    const workspace: SiteState = {
      ...emptySiteState(loop),
      drives: {
        d1: { name: 'Pages', pending: [], retry: {}, items: { p: { path: 'Old.loop', cTag: 'c1', outputs: [`${loopRoot}/Pages/Old.loop.md`], modified: '2026-09-01T09:00:00Z' } } },
      },
    };
    const listed: ReadonlyArray<SyncedSource> = [...sources, { kind: 'site', ...loop, lastRun: '', fileCount: 0 }];
    const store = (): FilesFake => storeOf({ [`${loopRoot}/.sync-state.json`]: serializeSiteState(workspace), [`${loopRoot}/Pages/Old.loop.md`]: 'text' });

    expect((await prune(store(), { skip: ['site'], sources: listed })).names).toStrictEqual(['Roadmap']);
    expect((await prune(store(), { skip: ['loop'], sources: listed })).names).toStrictEqual(['Northwind']);
  });

  it('a library page that does not write gives a warning, and the run goes on', async () => {
    const files = storeOf({}, 'Documents/_index.md');
    const { logger } = await prune(files);

    expect(logger.calls).toContainEqual({ level: 'warn', event: 'index.failed', meta: { path: `${LIBRARY}/_index.md`, cause: 'write-failed' } });
    expect(files.written.has(`${LIBRARY}/Budget.xlsx.md`)).toBe(false);
  });
});
