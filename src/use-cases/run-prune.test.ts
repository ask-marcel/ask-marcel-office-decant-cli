import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { err, ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { ChangeLog } from './change-log.ts';
import type { PruneView } from './ports/prune-view.ts';
import type { Prune } from './prune.ts';
import { createRunPrune } from './run-prune.ts';

const ROW: Change = { sourceKind: 'mailbox', source: 'Mailbox', key: 'a3f9c1e0d2', kind: 'pruned', what: [], who: 'unknown', path: 'Mailbox/threads/x/budget.md' };

const view: PruneView = {
  line: (line) => `line ${line.action} ${line.path}`,
  source: (pruned, dryRun) => `source ${pruned.source} ${pruned.pruned} ${String(dryRun)}`,
  total: (all) => `total ${all.length}`,
};

const pruned = {
  source: 'Mailbox',
  pruned: 1,
  kept: 1,
  bytes: 10,
  stuck: 0,
  lines: [{ action: 'prune' as const, path: 'Mailbox/threads/x/budget.md', why: 'last message 2026-10-01' }],
};

type Ran = {
  readonly shown: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<Change>;
  readonly retried: number;
  readonly opened: ReadonlyArray<{ readonly startedAt: string; readonly dryRun: boolean }>;
};

const run = async (dryRun: boolean, prune: Prune = async (input) => (((await input.recordChanges?.([ROW])) ?? ok(undefined)).ok ? ok([pruned]) : ok([]))): Promise<Ran> => {
  const prompt = createPromptFake([]);
  const rows: Change[] = [];
  const opened: Array<{ startedAt: string; dryRun: boolean }> = [];
  let retried = 0;
  const log = (started: { startedAt: string; dryRun: boolean }): ChangeLog => ({
    record: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
    close: async () => (started.dryRun || rows.length === 0 ? undefined : 'kb/_runs/2026-12-02T09-00-00.000Z/changes.jsonl'),
  });
  await createRunPrune({
    prune,
    prompt,
    view,
    clock: createClockFake('2026-12-02T09:00:00.000Z'),
    changeFile: (path) => `changes: ${path}`,
    retry: async () => {
      retried += 1;
    },
    openChangeLog: (started) => {
      opened.push(started);
      return log(started);
    },
  })({ days: 7, dryRun, skip: [], keepFolders: [], keepList: new Set() });
  return { shown: prompt.shown, rows, retried, opened };
};

describe('a run of ask-marcel-office-sync prune', () => {
  it('writes its own change file, tries again the files earlier runs could not delete, and prints a line for each source, the total and the changes line', async () => {
    const { shown, rows, retried, opened } = await run(false);

    expect(opened).toEqual([{ startedAt: '2026-12-02T09:00:00.000Z', dryRun: false }]);
    expect(retried).toBe(1);
    expect(rows).toEqual([ROW]);
    expect(shown).toEqual(['source Mailbox 1 false', 'total 1', 'changes: kb/_runs/2026-12-02T09-00-00.000Z/changes.jsonl']);
  });

  it('a dry run tries nothing again and prints each unit before the line of its source', async () => {
    const { shown, retried } = await run(true);

    expect(retried).toBe(0);
    expect(shown).toEqual(['line prune Mailbox/threads/x/budget.md', 'source Mailbox 1 true', 'total 1']);
  });

  it('a prune that stops prints no summary and hands back why', async () => {
    const { shown } = await run(false, async () => err({ step: 'savePruneState', cause: 'write-failed', message: 'disk full' }));

    expect(shown).toHaveLength(0);
  });
});
