import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import type { DriveState } from '../domain/site-state.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderFake, DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { Files } from './ports/files.ts';
import { createConvertFile } from './convert-file.ts';
import { createSyncSite } from './sync-site.ts';
import type { SourceRun, SyncSiteInput } from './sync-site.ts';

const ROOT = 'kb/SharePoint sites/Leads';
const STATE = `${ROOT}/.sync-state.json`;
const SITE = { id: 's1', name: 'Leads', webUrl: 'https://contoso.sharepoint.com/sites/x' };
const TABLE = "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the `--max-cells` 50,000 render cap._";
const QUOTED = '_\\[Quoted reply chain removed — pass --keep-quoted true to include it\\]_';
const DATE = '2026-05-12T09:31:00Z';

const NAMES = { i1: 'Stock.csv', i2: 'Offsite.msg', i3: 'Plan.docx', i4: 'Small.csv' } as const;
type Id = keyof typeof NAMES;

const noteAt = (id: Id): string => `${ROOT}/Documents/${NAMES[id]}.md`;

const item = (id: Id, over: Partial<DriveItem> = {}): DriveItem => ({
  id,
  name: NAMES[id],
  kind: 'file',
  size: 4096,
  path: NAMES[id],
  lastModified: DATE,
  cTag: 'c1',
  webUrl: `https://contoso.sharepoint.com/sites/x/${NAMES[id]}`,
  ...over,
});

const ITEMS = { i1: item('i1'), i2: item('i2'), i3: item('i3'), i4: item('i4') };

const BODIES: Readonly<Record<Id, string>> = { i1: TABLE, i2: `Yes.\n\n${QUOTED}`, i3: `A manual of the tool.\n\n${QUOTED}`, i4: '| a | b |' };

// What version 0.3.0 left: each note with its part cut, and no mark in the state.
const copied = (over: Partial<DriveState> = {}, seed: FilesFakeSeed = {}): FilesFake => {
  const ids = Object.keys(NAMES) as ReadonlyArray<Id>;
  const items = Object.fromEntries(ids.map((id) => [id, { path: NAMES[id], cTag: 'c1', outputs: [noteAt(id)], modified: DATE }]));
  const drive = { name: 'Documents', deltaLink: 'c1', pending: [], items, retry: {}, folders: {}, idsStamped: true, ...over };
  return createFilesFake({
    ...seed,
    texts: {
      [STATE]: JSON.stringify({ version: 1, source: { kind: 'site', ...SITE }, lastRun: '', drives: { d1: drive } }),
      ...Object.fromEntries(ids.map((id) => [noteAt(id), `---\npath: ${NAMES[id]}\n---\n\n${BODIES[id]}\n`])),
    },
  });
};

type Ran = { readonly run: SourceRun; readonly reader: DriveReaderFake; readonly rows: ReadonlyArray<unknown> };

const sync = async (files: Files, seed: DriveReaderSeed = {}, over: Partial<SyncSiteInput> & { readonly now?: string } = {}): Promise<Ran> => {
  const { now, ...input } = over;
  const reader = createDriveReaderFake({ items: ITEMS, ...seed });
  const rows: unknown[] = [];
  const deps = { reader, files, clock: createClockFake(...(now === undefined ? [] : [now])), logger: createLoggerFake(), progress: createProgressFake() };
  const done = await createSyncSite({ ...deps, kbRoot: 'kb', timezone: 'UTC', convertFile: createConvertFile(deps) })({
    site: SITE,
    drives: [{ id: 'd1', name: 'Documents' }],
    maxBytes: 1024 * 1024,
    dryRun: false,
    concurrency: 1,
    recordChanges: async (given) => {
      rows.push(...given);
      return { ok: true, value: undefined };
    },
    ...input,
  });
  if (!done.ok) throw new Error(`${done.error.cause}: ${done.error.message}`);
  return { run: done.value, reader, rows };
};

const asked = (reader: DriveReaderFake): ReadonlyArray<string> => reader.calls.filter((call) => /:i\d$/.test(call));

const driveIn = (files: FilesFake): DriveState => JSON.parse(files.written.get(STATE) ?? '').drives.d1;

describe('a table or a mail of a library whose note lacks a part', () => {
  it('is asked for one more time, and not again after that', async () => {
    const files = copied();
    const first = await sync(files);
    const second = await sync(files);

    expect(files.written.get(noteAt('i1'))).toContain('converted i1');
    expect(files.written.get(noteAt('i2'))).toContain('converted i2');
    expect(asked(first.reader).filter((call) => call.startsWith('item:'))).toEqual(['item:i1', 'item:i2']);
    expect(first.run.summary).toMatchObject({ converted: 2, failed: 0, archived: 0 });
    expect(first.run.remark).toBe('2 files of Leads, copied before, lacked a part of their text. They were read again.');
    expect(driveIn(files).lacking).toStrictEqual([]);
    expect(asked(second.reader)).toStrictEqual([]);
    expect(second.run.remark).toBeUndefined();
  });

  it('leaves a whole note and every other kind of file as it is', async () => {
    const files = copied();
    const before = [files.written.get(noteAt('i3')), files.written.get(noteAt('i4'))];
    await sync(files);

    expect([files.written.get(noteAt('i3')), files.written.get(noteAt('i4'))]).toEqual(before);
  });

  it('gives no row in the change file, and no copy in the archive', async () => {
    const files = copied();

    expect((await sync(files)).rows).toStrictEqual([]);
    expect(files.moves).toStrictEqual([]);
  });
});
