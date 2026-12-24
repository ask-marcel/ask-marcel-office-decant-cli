import { describe, expect, it } from 'bun:test';
import { boardWithout, renderPlanBoard } from '../domain/plan-document.ts';
import { emptyPlanState, serializePlanState } from '../domain/plan-state.ts';
import type { PlanTask } from '../domain/planner.ts';
import { ok } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';

const cardOf = (id: string, title: string): PlanTask => ({
  id,
  title,
  bucketId: 'b1',
  orderHint: '1',
  percentComplete: 100,
  priority: 5,
  start: '',
  due: '',
  completed: '',
  created: '',
  assigneeIds: [],
  labels: [],
  createdBy: '',
  etag: 'e1',
});

const boardOf = (titles: ReadonlyArray<string>, plan = 'Launch'): string =>
  renderPlanBoard({
    plan: { id: 'p1', title: plan, groupId: 'g1' },
    rows: titles.map((title) => ({ bucket: 'Done', task: cardOf(title, title), labels: [], assignees: [], link: `undated/${title}.md` })),
    syncedAt: '2026-12-24T08:00:00Z',
  });

describe('the board of a plan after a prune took cards off it', () => {
  it('counts the cards that are left, as the board drawn without the others does', () => {
    expect(boardWithout(boardOf(['Book hall', 'Print flyers', 'Send invites']), ['undated/Print flyers.md', 'undated/Send invites.md'])).toBe(boardOf(['Book hall']));
  });

  it('says that it has no tasks when no card is left', () => {
    expect(boardWithout(boardOf(['Book hall']), ['undated/Book hall.md'])).toBe(boardOf([]));
  });

  it('keeps its count when no card goes, and the words of a plan that reads like a count', () => {
    expect(boardWithout(boardOf(['Book hall']), ['undated/Other.md'])).toBe(boardOf(['Book hall']));
    expect(boardWithout(boardOf(['Book hall', 'Print flyers'], 'tasks: 2'), ['undated/Print flyers.md'])).toBe(boardOf(['Book hall'], 'tasks: 2'));
  });

  it('is written so by the prune', async () => {
    const root = 'kb/Planner/Launch';
    const file = `${root}/undated/Print flyers.md`;
    const record = { file, fingerprint: 'f1', lastModified: '', title: 'Print flyers', marks: { status: '100' } };
    const plan = { id: 'p1', title: 'Launch', groupId: 'g1' };
    const state = { ...emptyPlanState(plan), tasks: { done: record }, ages: { done: { completed: '2026-10-01' } } };
    const files = createFilesFake({
      texts: { [`${root}/.sync-state.json`]: serializePlanState(state), [file]: '# Print flyers', [`${root}/_board.md`]: boardOf(['Book hall', 'Print flyers']) },
    });
    await createPrune({
      files,
      disk: createPruneDiskFake(files),
      logger: createLoggerFake(),
      kbRoot: 'kb',
      timezone: 'UTC',
      today: () => '2026-12-02',
      sources: async () => ok([{ kind: 'plan', id: 'p1', name: 'Launch', lastRun: '', fileCount: 0 }]),
      owesDelete: async () => undefined,
    })({ days: 7, dryRun: false, skip: [], keepFolders: [], keepList: new Set(), recordChanges: async () => ok(undefined) });

    expect(files.written.get(`${root}/_board.md`)).toBe(boardOf(['Book hall']));
  });
});
