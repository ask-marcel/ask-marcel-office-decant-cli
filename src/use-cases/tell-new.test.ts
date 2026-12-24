import { describe, expect, it } from 'bun:test';
import { NOTHING_SEEN } from '../domain/new-sources.ts';
import type { NewSources } from '../domain/new-sources.ts';
import { err, ok } from '../domain/result.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { item } from '../test-helpers/look-for-new-harness.ts';
import type { HoldStore, StoreRefused } from './hold-store.ts';
import type { Seen } from './look-for-new.ts';
import type { SourceRun } from './sync-site.ts';
import { createTellNew } from './tell-new.ts';
import type { FinishedRun } from './tell-new.ts';

const RUN: SourceRun = {
  id: 't1',
  kind: 'team',
  source: 'Contoso',
  summary: { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
  notes: { skipped: [], failed: [], givenUp: [], archived: [] },
};
const UPDATE: Pick<FinishedRun, 'input' | 'ran'> = { input: { command: 'update', driveIds: [], maxBytes: 1, concurrency: 3, dryRun: false }, ran: ok([RUN]) };
const SEEN: Seen = { before: NOTHING_SEEN, heldSiteUrls: [], look: { at: '', listings: [], waiting: [], ownedSites: [], addresses: {}, isWhole: true } };
const TWO_NEW: NewSources = { ...NOTHING_SEEN, new: [item('t3'), item('t4')].map((one) => ({ ...one, kind: 'team', firstSeen: '' })) };
const HELD: StoreRefused = { kind: 'held', message: 'in use' };

type Told = { readonly steps: ReadonlyArray<string>; readonly logger: LoggerFake };

// `refusals`: what each try to hold the knowledge base gets, until there are none left.
const tell = async (
  run: Partial<FinishedRun>,
  { seen = SEEN, sources = TWO_NEW, refusals = [] }: { seen?: Seen | 'not due'; sources?: NewSources | 'none'; refusals?: ReadonlyArray<StoreRefused> } = {}
): Promise<Told> => {
  const [steps, left, logger] = [new Array<string>(), [...refusals], createLoggerFake()];
  const hold: HoldStore = async (command, work) => {
    steps.push(`hold ${command}`);
    const refused = left.shift();
    if (refused !== undefined) return err(refused);
    const done = await work();
    steps.push('let go');
    return ok(done);
  };
  const ask = async ({ concurrency }: { readonly concurrency: number }): Promise<Seen | undefined> => {
    steps.push(`ask ${concurrency}`);
    return seen === 'not due' ? undefined : seen;
  };
  const now = sources === 'none' ? undefined : sources;
  const keep = async (): Promise<NewSources | undefined> => {
    steps.push('keep');
    return now;
  };
  await createTellNew({
    look: { ask, keep },
    newSources: async () => now,
    report: async ({ new: { length } }) => {
      steps.push(`report ${length}`);
    },
    show: (count) => {
      steps.push(`show ${count}`);
    },
    wait: async (ms) => {
      steps.push(`wait ${ms}`);
    },
    logger,
  })({ ...UPDATE, hold, ...run });
  return { steps, logger };
};

describe('telling what is new, after an update', () => {
  it('asks while no process holds the knowledge base, and holds it only to write', async () => {
    expect((await tell({})).steps).toEqual(['ask 3', 'hold update', 'keep', 'report 2', 'let go', 'show 2']);
  });

  it('says the number of the last look when no look is due, and nothing when nothing is new', async () => {
    expect((await tell({}, { seen: 'not due' })).steps).toEqual(['ask 3', 'show 2']);
    expect((await tell({}, { sources: NOTHING_SEEN })).steps).toEqual(['ask 3', 'hold update', 'keep', 'report 0', 'let go']);
  });

  it('says nothing when the file cannot be read', async () => {
    expect((await tell({}, { sources: 'none' })).steps).toEqual(['ask 3', 'hold update', 'keep', 'let go']);
  });

  it('waits for another run to let the knowledge base go', async () => {
    const { steps, logger } = await tell({}, { refusals: [HELD] });

    expect(steps).toEqual(['ask 3', 'hold update', 'wait 10000', 'hold update', 'keep', 'report 2', 'let go', 'show 2']);
    expect(logger.calls).toHaveLength(0);
  });

  it('gives up after a minute, and at once when the lock cannot be made', async () => {
    const minute = await tell({}, { refusals: new Array<StoreRefused>(9).fill(HELD) });
    expect(minute.steps.filter((step) => step === 'hold update')).toHaveLength(6);
    expect(minute.steps).not.toContain('keep');
    expect(minute.logger.calls).toEqual([{ level: 'warn', event: 'new-sources.not-kept', meta: { cause: 'held' } }]);

    const broken = await tell({}, { refusals: [{ kind: 'lock-failed', message: 'no access' }] });
    expect(broken.steps).toEqual(['ask 3', 'hold update', 'show 2']);
    expect(broken.logger.calls).toEqual([{ level: 'warn', event: 'new-sources.not-kept', meta: { cause: 'lock-failed' } }]);
  });

  it.each([
    ['an update with --only', { input: { ...UPDATE.input, scope: { only: ['team' as const] } } }],
    ['a dry run', { input: { ...UPDATE.input, dryRun: true } }],
    ['a named run', { input: { ...UPDATE.input, command: 'sync' as const } }],
    ['a run that stopped', { ran: err({ step: 'delta', kind: 'auth', message: 'signed out' }) } as Partial<FinishedRun>],
    ['a run of no source', { ran: ok([]) }],
  ])('%s asks nothing and says nothing', async (_, run) => {
    expect((await tell(run)).steps).toHaveLength(0);
  });
});
