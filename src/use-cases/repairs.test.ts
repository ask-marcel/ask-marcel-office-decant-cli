import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { BesideItems } from './record-rows.ts';
import { textHash } from '../domain/content-hash.ts';
import { createRepairs, createSyncRepaired } from './repairs.ts';
import type { SourceRun } from './sync-site.ts';

const RUN: SourceRun = {
  id: 'mailbox',
  kind: 'mailbox',
  source: 'Mailbox',
  summary: { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
  notes: { skipped: [], failed: [], gaveUp: [], givenUp: [], archived: [] },
};

const after = async (copies: ReadonlyArray<string>, run: SourceRun = RUN): Promise<Result<SourceRun, string>> => {
  const repairs = createRepairs();
  repairs.copied('kb/_archive/2026-12-24/of the source before.md');
  return createSyncRepaired({
    repairs,
    kbRoot: 'kb',
    sync: async (): Promise<Result<SourceRun, string>> => {
      for (const copy of copies) repairs.copied(copy);
      return ok(run);
    },
  })({});
};

describe('what a run says of the old notes that it copied', () => {
  it('is nothing when there was none', async () => {
    expect(await after([])).toEqual(ok(RUN));
    expect(await after([], { ...RUN, remark: 'More.' })).toEqual(ok({ ...RUN, remark: 'More.' }));
  });

  it('is how many there were and where they are, on the screen and in the report', async () => {
    const one = '1 note in which somebody had written was written again. A copy of it, as it was, is in _archive/2026-12-25/.';
    const three = '3 notes in which somebody had written were written again. A copy of each, as it was, is in _archive/2026-12-25/, _archive/2026-12-25-2/.';

    expect(await after(['kb/_archive/2026-12-25/Mailbox/a.md'])).toEqual(ok({ ...RUN, remark: one, notes: { ...RUN.notes, putAside: one } }));
    expect(await after(['kb/_archive/2026-12-25/a.md', 'kb/_archive/2026-12-25/b/c.md', 'kb/_archive/2026-12-25-2/a.md'], { ...RUN, remark: 'More.' })).toEqual(
      ok({ ...RUN, remark: `More.\n${three}`, notes: { ...RUN.notes, putAside: three } })
    );
  });

  it('is there while the source still works, since one that is stopped never ends', async () => {
    const repairs = createRepairs();
    const said: Array<(() => string | undefined) | undefined> = [];
    const beforeStop = ({ putAside }: BesideItems): void => {
      said.push(putAside);
    };
    const sync = async (): Promise<Result<SourceRun, string>> => {
      repairs.copied('kb/_archive/2026-12-25/a.md');
      return new Promise<never>(() => undefined);
    };
    createSyncRepaired({ repairs, kbRoot: 'kb', sync })({ beforeStop }).catch(() => undefined);

    expect(said.map((tell) => tell?.())).toEqual(['1 note in which somebody had written was written again. A copy of it, as it was, is in _archive/2026-12-25/.']);
  });

  it('know the text of a note that is safe, from this run or from one before, and no other text of it', () => {
    const repairs = createRepairs();
    repairs.name(['kb/a.md'], [], [{ note: 'kb/a.md', text: textHash('Yes.') }]);
    expect([repairs.isSafe('kb/a.md', 'Yes.'), repairs.isSafe('kb/a.md', 'Yes. Ask Ann.'), repairs.isSafe('kb/b.md', 'Yes.')]).toEqual([true, false, false]);
    repairs.makeSafe('kb/a.md', 'No.');
    expect([repairs.isSafe('kb/a.md', 'Yes.'), repairs.isSafe('kb/a.md', 'No.')]).toEqual([false, true]);
    expect([repairs.safeText('kb/a.md'), repairs.safeText('kb/b.md')]).toEqual([textHash('No.'), undefined]);
  });

  it('starts with no reason and no note of the source before', async () => {
    const repairs = createRepairs();
    repairs.name(['kb/a.md'], ['throttled: busy']);
    repairs.makeSafe('kb/a.md', 'Yes.');
    repairs.remember('kb/a.md', { note: 'Yes.', isKept: false });
    await createSyncRepaired({ repairs, kbRoot: 'kb', sync: async (): Promise<Result<SourceRun, string>> => ok(RUN) })({});

    expect(repairs.reasons()).toStrictEqual([]);
    expect(repairs.isNamed('kb/a.md')).toBe(false);
    expect(repairs.safeText('kb/a.md')).toBeUndefined();
    expect(repairs.before('kb/a.md')).toBeUndefined();
  });

  it('is nothing for a source that stopped with an error', async () => {
    expect(await createSyncRepaired({ repairs: createRepairs(), kbRoot: 'kb', sync: async (): Promise<Result<SourceRun, string>> => err('busy') })({})).toEqual(err('busy'));
  });

  it('of a source that is read whole again are all but the pages that the tool draws, by their names and places', () => {
    const repairs = createRepairs();
    repairs.rereads('kb/Teams/Leads');
    const drawn = ['_index.md', '_members.md', '_board.md', '_org-chart.md', '_sync-report.md'].flatMap((page) => [page, `General/${page}`]);
    expect(drawn.filter((path) => repairs.isNamed(`kb/Teams/Leads/${path}`))).toStrictEqual([]);
    const notes = ['_plan.pdf.md', 'General/_plan.pdf.md', 'General/2026/_index.md', 'General/a.md'];
    expect(notes.filter((path) => repairs.isNamed(`kb/Teams/Leads/${path}`))).toEqual(notes);
    expect(['kb/Teams/Leads/a.pdf', 'kb/Teams/Leads-2/a.md'].map((path) => repairs.isNamed(path))).toEqual([false, false]);
  });

  it.each(['To Do/Tasks', 'OneNote/Work', 'Planner/Move', 'Calendar'])('are also a note of %s with the title of such a page, one folder below the source', (source) => {
    const repairs = createRepairs();
    repairs.rereads(`kb/${source}`);

    expect([`kb/${source}/2026-09-12/_index.md`, `kb/${source}/_index.md`].map((path) => repairs.isNamed(path))).toEqual([true, false]);
  });
});
