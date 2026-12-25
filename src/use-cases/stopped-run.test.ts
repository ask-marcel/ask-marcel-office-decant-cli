import { describe, expect, it } from 'bun:test';
import { NOTHING_CHOSEN } from '../domain/chosen-sources.ts';
import type { Chosen, ChosenSource } from '../domain/chosen-sources.ts';
import { NO_ACCESS_REASON } from '../domain/report.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { ChosenStore } from './chosen-store.ts';
import { openFirstCopy } from './first-copy.ts';
import type { SettledRun } from './first-copy.ts';
import type { RecordProblems } from './ports/record-problems.ts';
import type { StepError } from './ports/step-error.ts';
import { namingRun, stoppedWith } from './stopped-run.ts';
import type { SourceRun } from './sync-site.ts';

const SITE: ChosenSource = { kind: 'site', id: 'site-1', name: 'Northwind', parts: [{ id: 'd1', name: 'Documents' }] };
const LOCKED = { path: 'Budget.xlsx', reason: NO_ACCESS_REASON };
const LOST = { path: 'Plan.docx', reason: 'transient: timeout' };
const SAVED = { kind: 'site', source: 'Northwind', notes: { skipped: [LOCKED], failed: [], givenUp: [LOST], gaveUp: [LOST], archived: [] } } as const;
const REFUSED = err({ step: 'listItems', cause: 'permanent', status: 403, message: 'accessDenied', saved: SAVED });

const storeOf = (first: Chosen): ChosenStore => {
  let held = first;
  return {
    load: async () => ok(held),
    save: async (next) => {
      held = next;
      return ok(undefined);
    },
  };
};

// The same source refused after it saved two items, on each day.
const refusedOnDays = async (days: ReadonlyArray<string>): Promise<ReadonlyArray<SourceRun | undefined>> => {
  const store = storeOf({ ...NOTHING_CHOSEN, sources: [SITE] });
  const runs: Array<SourceRun | undefined> = [];
  for (const day of days) {
    const copy = await openFirstCopy(store, day, false);
    const settled = copy.ok ? await copy.value.settle(SITE, REFUSED, async () => []) : copy;
    runs.push(settled.ok ? settled.value.run : undefined);
  }
  return runs;
};

describe('a source of the first copy that was refused after it saved a part', () => {
  it('is named with what it saved on each day, also once it has no access', async () => {
    const [first, , third, fourth] = await refusedOnDays(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);

    expect([first, third, fourth].map((run) => run?.notes.skipped.map(({ path }) => path))).toEqual([['Budget.xlsx'], ['Budget.xlsx', 'Northwind'], ['Budget.xlsx']]);
    expect([first, third, fourth].map((run) => run?.notes.givenUp)).toEqual([[LOST], [LOST], [LOST]]);
    expect([first, third, fourth].map((run) => run?.notes.failed.map(({ path }) => path))).toEqual([['Northwind'], [], []]);
    expect([first, third, fourth].map((run) => [run?.summary.skipped, run?.summary.failed])).toEqual([
      [1, 2],
      [2, 1],
      [1, 1],
    ]);
  });
});

describe('a source of the first copy that was refused for the last time', () => {
  const settleOn = async (day: string, record: RecordProblems): Promise<{ readonly saved: number; readonly settled: Result<SettledRun, StepError> }> => {
    let saved = 0;
    const store = storeOf({ ...NOTHING_CHOSEN, sources: [{ ...SITE, refused: ['2026-12-01', '2026-12-02'] }] });
    const save: ChosenStore['save'] = async (next) => {
      saved += 1;
      return store.save(next);
    };
    const copy = await openFirstCopy({ ...store, save }, day, false, record);
    const settled = copy.ok ? await copy.value.settle(SITE, err({ step: 'listItems', cause: 'permanent', status: 403, message: 'accessDenied' }), async () => []) : copy;
    return { saved, settled };
  };

  it('stays chosen as it was when its row cannot be written, so the next run names it', async () => {
    const full = { step: 'recordProblems', cause: 'write-failed', message: 'disk full' };
    const { saved, settled } = await settleOn('2026-12-03', async () => err(full));

    expect(saved).toBe(0);
    expect(settled).toMatchObject({ ok: false, error: full });
  });

  it('gives only what no later run names again', async () => {
    const given: Array<ReadonlyArray<string>> = [];
    const record: RecordProblems = async ({ notes }) => {
      given.push([...notes.failed, ...notes.skipped].map(({ path }) => path));
      return ok(undefined);
    };
    await settleOn('2026-12-02', record);
    await settleOn('2026-12-03', record);

    expect(given).toEqual([[], ['Northwind']]);
  });
});

describe('what a source that stopped takes with its error', () => {
  const OWN = { kind: 'mailbox', source: 'Mailbox' } as const;
  const PART = { path: 'Costs.xlsx', reason: 'its pictures were left in the file' };

  it('is what it recorded, then the notes of its other work, and the sum of the files it made whole', async () => {
    const beside = [{ mended: async () => 2, notes: { failed: [PART] } }, { notes: { skipped: [PART], givenUp: [PART] } }, { mended: async () => 1 }];

    expect(await stoppedWith(SAVED, OWN, beside)).toEqual({
      mended: 3,
      saved: { ...SAVED, notes: { ...SAVED.notes, skipped: [LOCKED, PART], failed: [PART], givenUp: [LOST, PART] } },
    });
  });

  it.each(['skipped', 'failed', 'givenUp'] as const)('is the notes of its other work alone when it recorded nothing: %s', async (list) => {
    const notes = { skipped: [], failed: [], givenUp: [], archived: [], [list]: [PART] };

    expect(await stoppedWith(undefined, OWN, [{ notes: { [list]: [PART] } }])).toStrictEqual({ saved: { ...OWN, notes } });
  });

  it('is nothing when it did nothing yet', async () => {
    expect(await stoppedWith(undefined, OWN, [{ mended: async () => 0, notes: { failed: [] } }])).toStrictEqual({});
  });
});

describe('the run of a source that a stop came right after', () => {
  const run = (list?: string): SourceRun => ({
    ...{ id: 'site-1', kind: 'site', source: 'Northwind', summary: { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 } },
    notes: { skipped: [], failed: [], givenUp: [], archived: [], ...(list === undefined ? {} : { [list]: [LOST] }) },
  });

  it.each(['skipped', 'failed', 'givenUp', 'gaveUp', 'archived'])('is named when it has something to name: %s', (list) => {
    expect(namingRun(run(list))).toEqual([run(list)]);
  });

  it('is not named when it has nothing, or when there is none', () => {
    expect([...namingRun(run()), ...namingRun(undefined)]).toStrictEqual([]);
  });
});
