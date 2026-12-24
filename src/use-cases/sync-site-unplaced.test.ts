import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { createLastTries } from './last-tries.ts';
import type { DriveReaderError } from './ports/drive-reader.ts';
import { createSyncSite } from './sync-site.ts';

const STATE_PATH = 'kb/SharePoint sites/Projects/.sync-state.json';
const ids = Array.from({ length: 5 }, (_, at) => `01DOC${at}`);
const refusal = (error: DriveReaderError): Readonly<Record<string, DriveReaderError>> => Object.fromEntries(ids.map((id) => [id, error]));
const BUSY = refusal({ kind: 'transient', message: 'no answer' });
const DENIED = refusal({ kind: 'permanent', status: 403, message: 'Access denied' });

// Documents of a moved folder that were refused in three runs, asked for last on the day before.
const givenUpOn = (): FilesFake => {
  const drive = {
    name: 'Documents',
    deltaLink: 'cursor-1',
    folders: {},
    pending: [],
    items: Object.fromEntries(ids.map((id) => [id, { path: `Old/${id}.docx`, cTag: 'c1', outputs: [`kb/SharePoint sites/Projects/Documents/Old/${id}.docx.md`] }])),
    retry: {},
    idsStamped: true,
    unplaced: Object.fromEntries(ids.map((id) => [id, { attempts: 3, version: 'unread', name: `New/${id}.docx`, reason: 'permanent: Access denied', asked: '2026-07-22' }])),
  };
  const source = { kind: 'site', id: 'site-1', name: 'Projects', webUrl: 'https://tenant.example/sites/projects' };
  return createFilesFake({ texts: { [STATE_PATH]: JSON.stringify({ version: 1, source, lastRun: '2026-07-22T09:00:00Z', drives: { 'drive-1': drive } }) } });
};

const askedIn = async (files: FilesFake, failItemReads: Readonly<Record<string, DriveReaderError>>): Promise<ReadonlyArray<string>> => {
  const reader = createDriveReaderFake({ pages: [{ items: [], skipped: 0, deltaLink: 'cursor-2' }], failItemReads });
  const [logger, progress, clock] = [createLoggerFake(), createProgressFake(), createClockFake()];
  const syncSite = createSyncSite({
    reader,
    files,
    logger,
    progress,
    clock,
    kbRoot: 'kb',
    timezone: 'UTC',
    convertFile: createConvertFile({ reader, files, clock, logger, progress }),
    lastTries: createLastTries(async (work) => work()),
  });
  const ran = await syncSite({
    site: { id: 'site-1', name: 'Projects', webUrl: 'https://tenant.example/sites/projects' },
    drives: [{ id: 'drive-1', name: 'Documents' }],
    maxBytes: 1000,
    concurrency: 1,
    dryRun: false,
    since: undefined,
  });
  expect(ran.ok).toBe(true);
  return reader.calls.filter((call) => call.startsWith('item:'));
};

// A document that no run could convert yet has no record: only the retry list knows it.
const neverConverted = (): FilesFake => {
  const files = givenUpOn();
  const state = JSON.parse(files.written.get(STATE_PATH) ?? '') as { drives: Record<string, Record<string, unknown>> };
  const retry = Object.fromEntries(
    ids.map((id) => [id, { item: { id, name: `${id}.docx`, kind: 'file', size: 10, path: `Old/${id}.docx`, webUrl: '', cTag: 'c1' }, attempts: 1, reason: 'no answer' }])
  );
  const drives = { 'drive-1': { ...state.drives['drive-1'], items: {}, retry } };
  return createFilesFake({ texts: { [STATE_PATH]: JSON.stringify({ ...state, drives }) } });
};

describe('a document of a moved folder that was never converted', () => {
  it('is asked for as well', async () => {
    expect(await askedIn(neverConverted(), DENIED)).toEqual(ids.map((id) => `item:${id}`));
  });
});

describe('many documents of a moved folder given up on', () => {
  it('a busy service ends their tries for the run, and the next run asks for the others', async () => {
    const files = givenUpOn();

    expect(await askedIn(files, BUSY)).toEqual(ids.slice(0, 3).map((id) => `item:${id}`));
    expect(await askedIn(files, BUSY)).toEqual(ids.slice(3).map((id) => `item:${id}`));
  });

  it('a refusal of each one is an answer, so all are asked for', async () => {
    expect(await askedIn(givenUpOn(), DENIED)).toHaveLength(ids.length);
  });
});
