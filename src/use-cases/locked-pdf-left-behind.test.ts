import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderFake, DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { createSyncSite } from './sync-site.ts';
import type { RunSummary } from './sync-site.ts';

const LOCKED = { kind: 'protected', message: 'pdf is password-protected' } as const;
const ROOT = 'kb/SharePoint sites/Leads';
const STATE = `${ROOT}/.sync-state.json`;
const PDF = `${ROOT}/Documents/Contracts/Contract.pdf`;
const SITE = { id: 's1', name: 'Leads', webUrl: 'https://contoso.sharepoint.com/sites/x' };

const item = (over: Partial<DriveItem> = {}): DriveItem => ({
  id: 'i1',
  name: 'Contract.pdf',
  kind: 'file',
  size: 4096,
  path: 'Contracts/Contract.pdf',
  lastModified: '2026-05-12T09:31:00Z',
  cTag: 'c1',
  webUrl: 'https://contoso.sharepoint.com/sites/x/Contract.pdf',
  ...over,
});

// What version 0.3.0 left: a record with no file, and the PDF on the disk or not.
const leftBehind = (onDisk = true, path = 'Contracts/Contract.pdf'): FilesFake => {
  const record = { path, cTag: 'c1', outputs: [], modified: '2026-05-12T09:31:00Z' };
  const drive = { name: 'Documents', deltaLink: 'c1', pending: [], items: { i1: record }, retry: {}, folders: {}, idsStamped: true };
  return createFilesFake({
    texts: {
      [STATE]: JSON.stringify({ version: 1, source: { kind: 'site', ...SITE }, lastRun: '', drives: { d1: drive } }),
      ...(onDisk ? { [`${ROOT}/Documents/${path}`]: 'PDF' } : {}),
    },
  });
};

const sync = async (files: FilesFake, seed: DriveReaderSeed, since?: string): Promise<{ readonly summary: RunSummary; readonly reader: DriveReaderFake }> => {
  const reader = createDriveReaderFake({ items: { i1: item() }, failMarkdown: LOCKED, ...seed });
  const deps = { reader, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake() };
  const done = await createSyncSite({ ...deps, kbRoot: 'kb', timezone: 'UTC', convertFile: createConvertFile(deps) })({
    site: SITE,
    drives: [{ id: 'd1', name: 'Documents' }],
    maxBytes: 1024 * 1024,
    dryRun: false,
    concurrency: 1,
    ...(since === undefined ? {} : { since }),
  });
  if (!done.ok) throw new Error(done.error.message);
  return { summary: done.value.summary, reader };
};

const asked = (reader: DriveReaderFake): ReadonlyArray<string> => reader.calls.filter((call) => call.endsWith(':i1'));

describe('a locked PDF that version 0.3.0 left on the disk with no note', () => {
  it('gets its note and its place in the state in the next run, and is not asked for again', async () => {
    const files = leftBehind();
    const first = await sync(files, {});
    const second = await sync(files, {});

    expect(first.summary).toMatchObject({ converted: 1, failed: 0, skipped: 0 });
    expect(files.written.get(`${PDF}.md`)).toContain('This PDF is protected by a password');
    expect(JSON.parse(files.written.get(STATE) ?? '')).toMatchObject({ drives: { d1: { items: { i1: { cTag: 'c1', outputs: [PDF, `${PDF}.md`] } } } } });
    expect(asked(second.reader)).toStrictEqual([]);
  });

  it('gets it also when it is older than the first day of the run, or when the run lists the whole library', async () => {
    const older = leftBehind();
    const whole = leftBehind();

    expect((await sync(older, {}, '2026-08-01')).summary.converted).toBe(1);
    expect((await sync(whole, { pages: [{ items: [item()], skipped: 0, deltaLink: 'c2' }] })).summary.converted).toBe(1);
  });

  it('is looked for again by the next run when Microsoft 365 did not give it', async () => {
    const files = leftBehind();
    const refused = await sync(files, { failItemReads: { i1: { kind: 'throttled', message: 'slow down' } } });

    expect(refused.summary).toMatchObject({ converted: 0, failed: 0 });
    expect((await sync(files, {})).summary.converted).toBe(1);
  });

  it('has the ordinary tries when its bytes are refused, and is not read by id beside them', async () => {
    const files = leftBehind();
    const busy: DriveReaderSeed = { failItems: { i1: { kind: 'throttled', message: 'slow down' } } };

    expect((await sync(files, busy)).summary.failed).toBe(1);
    expect(asked((await sync(files, busy)).reader)).toEqual(['bytes:i1']);
  });
});

describe('a file that was left out for another reason', () => {
  it('is not asked for when no file of it is on the disk, or when it is no PDF', async () => {
    expect(asked((await sync(leftBehind(false), {})).reader)).toStrictEqual([]);
    expect(asked((await sync(leftBehind(true, 'Contracts/Contract.docx'), {})).reader)).toStrictEqual([]);
  });

  it('stays left out when it is larger than the cap now', async () => {
    expect((await sync(leftBehind(), { items: { i1: item({ size: 2 * 1024 * 1024 }) } })).summary).toMatchObject({ converted: 0, skipped: 0 });
  });
});
