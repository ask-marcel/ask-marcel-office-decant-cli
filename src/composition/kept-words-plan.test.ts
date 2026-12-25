import { describe, expect, it } from 'bun:test';
import type { PlanTask } from '../domain/planner.ts';
import { ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { archiveDays } from '../test-helpers/repair-world.ts';
import type { Result } from '../domain/result.ts';
import type { Files, FilesError } from '../use-cases/ports/files.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const PLAN = { id: 'p1', title: 'Offsite', groupId: 'g1' };
const TASK: PlanTask = {
  ...{ id: 't1', title: 'Venue', bucketId: 'b1', orderHint: '1', percentComplete: 100, priority: 5, assigneeIds: [], labels: [], createdBy: 'Jane Doe', etag: 'e1' },
  ...{ start: '', due: '', completed: '2026-12-19', created: '2026-12-01T09:00:00Z' },
};
const CARD = 'kb/Planner/Offsite/To do/Venue.md';
const COPY = 'kb/_archive/2026-12-24/Planner/Offsite/To do/Venue.md';
const LINE = '1 note in which somebody had written was written again. A copy of it, as it was, is in _archive/2026-12-24/.';

const FULL: Result<never, FilesError> = { ok: false, error: { kind: 'write-failed', path: '', message: 'the disk is full' } };

// One run of the wired program over the plan. `isFull` says that the disk refuses the state and the list of problems once the
// copy is there, so the plan stops with nothing recorded.
const run = async (files: FilesFake, over: Partial<RunSyncInput>, completed: string, day: string, isFull = false): Promise<string> => {
  const prompt = createPromptFake([]);
  const write: Files['writeText'] = async (path, text) => {
    const isRefused = isFull && files.written.has(COPY) && /(?:sync-state\.json|jsonl)$/.test(path);
    return isRefused ? FULL : files.writeText(path, text);
  };
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files: { ...files, writeText: write, listDirectoryNames: async (path) => (path === 'kb/_archive' ? ok(archiveDays(files)) : files.listDirectoryNames(path)) },
    runFolders: { appendText: write, removeFolder: async () => ok(undefined) },
    ...{ prompt, logger: createLoggerFake(), progress: createProgressFake(), clock: createClockFake(`2026-12-${day}T10:00:00Z`) },
    plan: createPlanReaderFake({ plans: [PLAN], buckets: { p1: [{ id: 'b1', name: 'To do', orderHint: '1' }] }, tasks: { p1: [{ ...TASK, completed, due: completed }] } }),
    api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
  });
  await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false, ...over });
  return prompt.shown.join('\n');
};

const HELD_OPEN: Result<never, FilesError> = { ok: false, error: { kind: 'read-failed', path: '', message: 'held open' } };

describe('a card of Planner with a wrong day of version 0.3.0, when the disk refuses', () => {
  it.each([
    ['to give it', (files: FilesFake): Partial<Files> => ({ readText: async (path) => (path === CARD ? HELD_OPEN : files.readText(path)) }), 'held open'],
    [
      'to take its copy',
      (files: FilesFake): Partial<Files> => ({ writeText: async (path, text) => (path.includes('_archive') ? FULL : files.writeText(path, text)) }),
      'the disk is full',
    ],
  ] as const)('%s, stays as it is and is named, and the next good run copies it', async (_, over, said) => {
    const files = createFilesFake({ directories: { kb: ['Planner'], 'kb/Planner': ['Offsite'] } });
    await run(files, { command: 'sync', planId: 'p1' }, '2026-12-18', '20');
    const own = `${files.written.get(CARD) ?? ''}\nAsk Ben\n`;
    files.written.set(CARD, own);
    for (const day of ['21', '22', '23']) {
      await run({ ...files, ...over(files) }, {}, '2026-12-19', day);
      expect([day, files.written.get(CARD)]).toEqual([day, own]);
      expect(files.written.get('kb/_sync-report.md')).toContain(said);
    }
    await run(files, {}, '2026-12-19', '24');

    expect(files.written.get(COPY)).toBe(own);
    expect(files.written.get(CARD)).toMatch(/completed: "2026-12-19"[^]*\n\nAsk Ben\n$/);
  });
});

describe('the board of a plan that a repair draws again, when the disk refuses', () => {
  const BOARD = 'kb/Planner/Offsite/_board.md';
  const isCopyOfBoard = (path: string): boolean => path.includes('/_archive/') && path.endsWith('/Planner/Offsite/_board.md');
  it.each([
    ['to give it', (files: FilesFake): Partial<Files> => ({ readText: async (path) => (path === BOARD ? HELD_OPEN : files.readText(path)) })],
    ['to take it', (files: FilesFake): Partial<Files> => ({ writeText: async (path, text) => (path === BOARD ? FULL : files.writeText(path, text)) })],
    ['to take its copy', (files: FilesFake): Partial<Files> => ({ writeText: async (path, text) => (isCopyOfBoard(path) ? FULL : files.writeText(path, text)) })],
  ] as const)('%s on some days, is named, keeps the words of a person in it or in a copy, and a board of nobody is not copied', async (_, over) => {
    for (const own of ['\nAsk Ben\n', '']) {
      const files = createFilesFake({ directories: { kb: ['Planner'], 'kb/Planner': ['Offsite'] } });
      await run(files, { command: 'sync', planId: 'p1' }, '2026-12-18', '20');
      const held = `${files.written.get(BOARD) ?? ''}${own}`;
      files.written.set(BOARD, held);
      const copies = (): ReadonlyArray<string> => [...files.written].flatMap(([path, text]) => (isCopyOfBoard(path) ? [text] : []));
      for (const day of ['21', '22', '23', '24']) {
        await run({ ...files, ...(day < '23' ? over(files) : {}) }, {}, '2026-12-19', day);
        expect([day, files.written.get(BOARD) === held || own === '' || copies().includes(held)]).toEqual([day, true]);
        const isDrawn = files.written.get(BOARD)?.includes('2026-12-19') === true;
        const report = files.written.get('kb/_sync-report.md') ?? '';
        expect([day, report.includes('_board.md'), report.includes(' 1 failed.')]).toEqual([day, !isDrawn, !isDrawn]);
      }

      expect(files.written.get(BOARD)).toContain('2026-12-19');
      expect(copies()).toEqual(own === '' ? [] : [held]);
    }
  });
});

describe('a plan that a repair writes again, when the run is killed after one of its writes', () => {
  it('has each word of a person after the next run, in the card and on the board, and draws the board', async () => {
    const first = createFilesFake({ directories: { kb: ['Planner'], 'kb/Planner': ['Offsite'] } });
    await run(first, { command: 'sync', planId: 'p1' }, '2026-12-18', '20');
    const BOARD = 'kb/Planner/Offsite/_board.md';
    for (const [path, own] of [
      [CARD, 'Ask Ann'],
      [BOARD, 'Ask Ben'],
    ] as const)
      first.written.set(path, `${first.written.get(path) ?? ''}\n${own}\n`);
    const after = async (last: number): Promise<{ readonly files: FilesFake; readonly writes: number }> => {
      const files = createFilesFake({ texts: Object.fromEntries(first.written), directories: { kb: ['Planner'], 'kb/Planner': ['Offsite'] } });
      let writes = 0;
      const writeText: Files['writeText'] = async (path, text) => {
        if (writes >= last) throw new Error('killed');
        writes += 1;
        return files.writeText(path, text);
      };
      await run({ ...files, writeText }, {}, '2026-12-19', '21').catch(() => undefined);
      return { files, writes };
    };
    const { writes } = await after(Infinity);
    const lost: string[] = [];
    for (let last = 0; last < writes; last += 1) {
      const { files } = await after(last);
      await run(files, {}, '2026-12-19', '22');
      const all = [...files.written.values()].join('\n');
      lost.push(...['Ask Ann', 'Ask Ben'].filter((own) => !all.includes(own)).map((own) => `killed after write ${last}: ${own}`));
      if (files.written.get(BOARD)?.includes('2026-12-19') !== true) lost.push(`killed after write ${last}: the board`);
    }

    expect(writes).toBeGreaterThan(4);
    expect(lost).toStrictEqual([]);
  });
});

describe('a card of Planner with a wrong day of version 0.3.0, in which somebody had written', () => {
  for (const isFull of [false, true]) {
    it(`is copied, and the screen and the report say it, ${isFull ? 'also when the plan stops after it' : 'one time'}`, async () => {
      const files = createFilesFake({ directories: { kb: ['Planner'], 'kb/Planner': ['Offsite'] } });
      await run(files, { command: 'sync', planId: 'p1' }, '2026-12-18', '22');
      const own = `${files.written.get(CARD) ?? ''}\nAsk Ben\n`;
      files.written.set(CARD, own);
      const shown = await run(files, {}, '2026-12-19', '24', isFull);

      expect(files.written.get(COPY)).toBe(own);
      expect(files.written.get(CARD)).toMatch(/completed: "2026-12-19"[^]*\n\nAsk Ben\n$/);
      const report = files.written.get('kb/_sync-report.md') ?? '';
      expect([shown, report].map((text) => text.split(LINE).length - 1)).toEqual([1, 1]);
      expect(report.includes('the disk is full')).toBe(isFull);
    });
  }
});
