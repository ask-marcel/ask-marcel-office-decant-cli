import { describe, expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createRepairs, createSyncRepaired } from './repairs.ts';
import type { SourceRun } from './sync-site.ts';
import type { KeptCopies, RefusedPage, WordGuard } from './word-guard.ts';

const RUN: SourceRun = {
  id: 'mailbox',
  kind: 'mailbox',
  source: 'Mailbox',
  summary: { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 1, queued: 0 },
  notes: { skipped: [], failed: [{ path: '_board.md', reason: 'held open' }], givenUp: [], archived: [] },
};

type Said = Pick<WordGuard, 'kept' | 'refusedPages' | 'restart'> & { readonly starts: () => number };

const words = (kept: KeptCopies, pages: ReadonlyArray<RefusedPage>): Said => {
  let starts = 0;
  return {
    kept: () => kept,
    refusedPages: () => pages,
    restart: () => {
      starts += 1;
    },
    starts: () => starts,
  };
};

const after = async (said: Said, copied: ReadonlyArray<string> = []): Promise<Result<SourceRun, string>> => {
  const repairs = createRepairs();
  return createSyncRepaired({
    repairs,
    words: said,
    kbRoot: 'kb',
    sync: async (): Promise<Result<SourceRun, string>> => {
      for (const copy of copied) repairs.copied(copy);
      return ok(RUN);
    },
  })({});
};

describe('what a source says of its ordinary writes', () => {
  it('is nothing more when no note was copied and no page was refused', async () => {
    const said = words({ changed: [], unknown: [] }, []);

    expect(await after(said)).toEqual(ok(RUN));
    expect(said.starts()).toBe(2);
  });

  it('is one sentence for each cause of a copy, after the one of the repairs', async () => {
    const said = words({ changed: ['kb/_archive/2026-09-10/a.md'], unknown: ['kb/_archive/2026-09-10/b.md'] }, []);
    const done = await after(said, ['kb/_archive/2026-09-10/c.md']);
    const line = done.ok ? done.value.remark : '';

    expect(line).toMatch(/^1 note in which somebody had written .* 1 note was not as the last run had recorded it.* 1 note was copied to _archive\/2026-09-10\/ before/);
    expect(done.ok ? done.value.notes.putAside : '').toBe(line ?? 'none');
  });

  it('names a refused page as a failure, but not one that the sync named itself', async () => {
    const page = { path: 'Mailbox/_index.md', reason: 'held open' };
    const done = await after(words({ changed: [], unknown: [] }, [{ path: 'Planner/Launch/_board.md', reason: 'held open' }, page]));

    expect(done).toEqual(ok({ ...RUN, summary: { ...RUN.summary, failed: 2 }, notes: { ...RUN.notes, failed: [...RUN.notes.failed, page] } }));
  });
});
