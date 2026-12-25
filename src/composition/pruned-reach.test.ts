import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { READ_BACK_SOURCES } from '../test-helpers/read-back-sources.ts';
import { buildDeps } from './build-deps.ts';
import { readKeptConfig } from './kept-zone.ts';

const SETTINGS = 'kb/.sync-settings.json';
const [MAILBOX] = READ_BACK_SOURCES;

// `prune --older-than 7` on a mailbox that was read back to the 20th of November.
const pruned = async (settings: string | undefined): Promise<unknown> => {
  if (MAILBOX === undefined) throw new Error('no mailbox');
  const state = JSON.stringify({ ...JSON.parse(MAILBOX.state), pruneOwed: ['kb/old.md'] });
  const files = createFilesFake({ texts: { [MAILBOX.path]: state, ...(settings === undefined ? {} : { [SETTINGS]: settings }) } });
  const config = await readKeptConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }, files);
  const { runPrune } = buildDeps(config, { files, prompt: createPromptFake([]), logger: createLoggerFake(), clock: createClockFake('2026-12-02T10:00:00Z') });
  expect(await runPrune({ days: 7, dryRun: false, skip: [], keepFolders: [], keepList: new Set() })).toMatchObject({ ok: true });
  return JSON.parse(files.written.get(MAILBOX.path) ?? '{}');
};

describe('the prune command and the first day that the settings keep', () => {
  it('notes the day, a count of days as the day it comes to, and all as everything', async () => {
    expect(await pruned('{"since":"2026-08-01"}')).toMatchObject({ prunedBefore: '2026-11-25', reachedBack: { me: '2026-08-01' } });
    expect(await pruned('{"sinceDays":30}')).toMatchObject({ reachedBack: { me: '2026-11-02' } });
    expect(await pruned('{"since":"all"}')).toMatchObject({ reachedBack: { me: '' } });
  });

  it('notes nothing when no day is kept, or one that does not read', async () => {
    for (const settings of [undefined, '{"since":"soon"}']) {
      const state = await pruned(settings);
      expect(state).toMatchObject({ prunedBefore: '2026-11-25' });
      expect(state).not.toHaveProperty('reachedBack');
    }
  });
});
