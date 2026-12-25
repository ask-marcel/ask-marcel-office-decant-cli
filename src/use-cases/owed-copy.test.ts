import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createAsideLedger } from './aside-ledger.ts';

const canDelete = async (ledger: string | undefined, path: string): Promise<boolean> => {
  const files = createFilesFake({ texts: ledger === undefined ? {} : { 'kb/.sync-aside.json': ledger } });
  return createAsideLedger(files, { clock: createClockFake('2026-12-25T10:00:00Z'), kbRoot: 'kb', logger: createLoggerFake(), timezone: 'UTC' }).canDelete(path);
};

describe('what the ledger says of a file that a later run can delete', () => {
  it('is yes for one that is owed a delete, and no for one that is owed a move and for any other', async () => {
    const stuck = { cause: 'write-failed', since: '2026-12-01T10:00:00Z' };
    const ledger = JSON.stringify({ 'kb/a.md': { ...stuck, action: 'delete' }, 'kb/b.md': stuck });

    expect([await canDelete(ledger, 'kb/a.md'), await canDelete(ledger, 'kb/b.md'), await canDelete(ledger, 'kb/c.md')]).toEqual([true, false, false]);
    expect(await canDelete(undefined, 'kb/a.md')).toBe(false);
  });

  it('is yes for every file when the ledger does not read, since nobody knows', async () => {
    expect(await canDelete('{', 'kb/a.md')).toBe(true);
  });
});
