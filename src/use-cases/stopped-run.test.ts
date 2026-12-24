import { describe, expect, it } from 'bun:test';
import { NOTHING_CHOSEN } from '../domain/chosen-sources.ts';
import type { Chosen, ChosenSource } from '../domain/chosen-sources.ts';
import { NO_ACCESS_REASON } from '../domain/report.ts';
import { err, ok } from '../domain/result.ts';
import type { ChosenStore } from './chosen-store.ts';
import { openFirstCopy } from './first-copy.ts';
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
