import { describe, expect, it } from 'bun:test';
import { idHash } from '../domain/kb-path.ts';
import type { Change } from '../domain/change-row.ts';
import { emptyNotebookState, serializeNotebookState } from '../domain/notebook-state.ts';
import type { NotebookState } from '../domain/notebook-state.ts';
import { ok } from '../domain/result.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import type { PruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';

const ROOT = 'kb/OneNote/Field notes';
const STATE = `${ROOT}/.sync-state.json`;
const OLD = `${ROOT}/Visits/Site visit.md`;
const FRESH = `${ROOT}/Visits/Plan.md`;
const sources: ReadonlyArray<SyncedSource> = [{ kind: 'notebook', id: 'n1', name: 'Field notes', lastRun: '', fileCount: 0 }];

const held: NotebookState = {
  ...emptyNotebookState({ id: 'n1', name: 'Field notes', webUrl: '', site: undefined }),
  pages: {
    p1: { file: OLD, lastModified: '2026-09-01T09:00:00Z', title: 'Site visit', section: 's1' },
    p2: { file: FRESH, lastModified: '2026-12-01T09:00:00Z', title: 'Plan', section: 's1' },
  },
};

const storeOf = (state: NotebookState = held): FilesFake => createFilesFake({ texts: { [STATE]: serializeNotebookState(state), [OLD]: '# Site visit', [FRESH]: '# Plan' } });

type Pruned = { readonly rows: ReadonlyArray<Change>; readonly outcome: Awaited<ReturnType<ReturnType<typeof createPrune>>>; readonly disk: PruneDiskFake };

const prune = async (files: FilesFake, dryRun = false, listed: ReadonlyArray<SyncedSource> = sources): Promise<Pruned> => {
  const rows: Change[] = [];
  const disk = createPruneDiskFake(files);
  const outcome = await createPrune({
    files,
    disk,
    logger: createLoggerFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok(listed),
    owesDelete: async () => undefined,
  })({
    days: 7,
    dryRun,
    skip: [],
    keepFolders: [],
    keepList: new Set(),
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  return { rows, outcome, disk };
};

describe('pruning a notebook', () => {
  it('a page older than the limit goes, one row says so, and the state keeps the mark with nothing owed', async () => {
    const files = storeOf();
    const { rows } = await prune(files);
    const saved = JSON.parse(files.written.get(STATE) ?? '{}');

    expect(files.written.has(OLD)).toBe(false);
    expect(files.written.has(FRESH)).toBe(true);
    expect(rows.map((row) => [row.sourceKind, row.source, row.key, row.kind, row.path])).toEqual([
      ['notebook', 'Field notes', 'p1', 'pruned', 'OneNote/Field notes/Visits/Site visit.md'],
    ]);
    expect(Object.keys(saved.pages)).toStrictEqual(['p2']);
    expect([saved.prunedBefore, saved.pruneOwed]).toStrictEqual(['2026-11-25', undefined]);
  });

  it('a dry run deletes nothing, writes no row and leaves the state as it was', async () => {
    const files = storeOf();
    const before = new Map(files.written);
    const { rows, outcome } = await prune(files, true);

    expect(files.written).toEqual(before);
    expect(rows).toStrictEqual([]);
    expect(outcome.ok && outcome.value.map((source) => source.lines)).toEqual([
      [{ action: 'prune', path: 'OneNote/Field notes/Visits/Site visit.md', why: 'last edit 2026-09-01' }],
    ]);
  });

  it('a prune killed after its state save leaves the files owed, and the next prune deletes them, but not a note a page holds again', async () => {
    const other = { file: `${ROOT}/Visits/Agenda.md`, lastModified: '2026-12-01T10:00:00Z', title: 'Agenda', section: 's1' };
    const left: NotebookState = { ...held, pages: { p2: held.pages['p2'] ?? other, p3: other }, prunedBefore: '2026-11-25', pruneOwed: [OLD, FRESH] };
    const files = storeOf(left);
    const { disk, rows } = await prune(files);

    expect(disk.removed).toStrictEqual([OLD]);
    expect(files.written.get(FRESH)).toBe('# Plan');
    expect(rows).toHaveLength(0);
    expect(JSON.parse(files.written.get(STATE) ?? '{}').pruneOwed).toBeUndefined();
  });

  it('the second notebook of a name is pruned in its own folder, and the first one is left', async () => {
    const own = `${ROOT}-${idHash('n2').slice(0, 8)}`;
    const second = JSON.parse(serializeNotebookState(held).replaceAll(ROOT, own).replaceAll('"n1"', '"n2"'));
    const files = createFilesFake({
      texts: { ...Object.fromEntries(storeOf().written), [`${own}/.sync-state.json`]: JSON.stringify(second), [OLD.replace(ROOT, own)]: '# Site visit' },
    });
    await prune(files, false, [{ kind: 'notebook', id: 'n2', name: 'Field notes', lastRun: '', fileCount: 0 }]);
    expect([files.written.has(OLD), files.written.has(OLD.replace(ROOT, own))]).toEqual([true, false]);
  });

  it('a notebook with no state file is passed over, and a source of another kind with the same name is not pruned as a notebook', async () => {
    const files = storeOf();
    const { rows, outcome } = await prune(files, false, [
      { kind: 'notebook', id: 'n2', name: 'Contoso', lastRun: '', fileCount: 0 },
      { kind: 'group', id: 'g1', name: 'Field notes', lastRun: '', fileCount: 0 },
    ]);

    expect(outcome).toEqual(ok([]));
    expect(rows).toStrictEqual([]);
    expect(files.written.has(OLD)).toBe(true);
  });
});
