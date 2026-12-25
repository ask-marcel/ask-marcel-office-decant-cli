import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import type { DriveState } from '../domain/site-state.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { askAgain, lackingNotes } from './lacking-notes.ts';
import type { AskedAgain } from './lacking-notes.ts';

const LIMIT = 4096;
const NOTE = 'kb/SharePoint sites/Leads/Documents/Stock.csv.md';

const stock = (size: number): DriveItem => ({
  id: 'i1',
  name: 'Stock.csv',
  kind: 'file',
  size,
  path: 'Stock.csv',
  lastModified: '2026-05-12T09:31:00Z',
  cTag: 'c1',
  webUrl: 'https://contoso.sharepoint.com/sites/x/Stock.csv',
});

const library = (outputs: ReadonlyArray<string>): DriveState => ({ name: 'Documents', pending: [], items: { i1: { path: 'Stock.csv', cTag: 'c1', outputs } }, retry: {} });

const ask = async (seed: DriveReaderSeed): Promise<{ readonly asked: AskedAgain; readonly logger: LoggerFake }> => {
  const logger = createLoggerFake();
  const done = await askAgain(
    { reader: createDriveReaderFake(seed), logger },
    { driveId: 'd1', concurrency: 2, maxBytes: LIMIT, known: library([NOTE]), lacking: ['i1'], items: [] }
  );
  if (!done.ok) throw new Error(done.error.message);
  return { asked: done.value, logger };
};

describe('a table of a library whose note lacks a part', () => {
  it('is converted once more when it is as large as the size limit, and only a larger one is left out', async () => {
    const atLimit = await ask({ items: { i1: stock(LIMIT) } });
    const above = await ask({ items: { i1: stock(LIMIT + 1) } });

    expect([atLimit.asked.again.map((item) => item.id), atLimit.asked.lacking]).toEqual([['i1'], ['i1']]);
    expect([above.asked.again, above.asked.lacking]).toEqual([[], []]);
  });

  it('is in the log by its ids and the kind of the refusal, without its name, when Microsoft refuses it', async () => {
    const { logger } = await ask({ failItemReads: { i1: { kind: 'permanent', message: 'no access to Stock.csv' } } });

    expect(logger.calls).toEqual([{ level: 'warn', event: 'sync.reread-failed', meta: { driveId: 'd1', itemId: 'i1', cause: 'permanent' } }]);
  });
});

describe('a table that was left out for its size and has no note', () => {
  it('is not taken for one that lacks a part while the disk gives no note', async () => {
    const files = createFilesFake({ failReadWith: { kind: 'read-failed', path: NOTE, message: 'locked' } });

    expect(await lackingNotes(files, library([NOTE]))).toEqual(['i1']);
    expect(await lackingNotes(files, library([]))).toStrictEqual([]);
  });
});
