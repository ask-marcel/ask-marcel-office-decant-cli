import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { emptyPlanState, serializePlanState } from '../domain/plan-state.ts';
import type { Plan, PlanTask } from '../domain/planner.ts';
import { emptyTodoState, serializeTodoState } from '../domain/todo-state.ts';
import { err, ok } from '../domain/result.ts';
import { createDisk } from '../infra/disk.ts';
import { createSourceWaits } from '../infra/source-waits.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import { createPacedStates } from '../use-cases/paced-states.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const root = mkdtempSync(join(tmpdir(), 'contoso-before-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const filesIn = (folder: string): ReadonlyMap<string, string> =>
  new Map(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .map((path) => [path, readFileSync(path, 'utf8')])
  );

const WHEN = '2026-10-17T10:00:00Z';
const planOf = (id: string, title: string): Plan => ({ id, title, groupId: 'group-1' });
const cardOf = (title: string): PlanTask => ({
  ...{ id: title, title, bucketId: 'b', orderHint: title === 'Offsite' ? '1' : '2', percentComplete: 0, priority: 5, start: '', due: '', completed: '', created: WHEN },
  ...{ assigneeIds: [], labels: [], createdBy: 'Jane Doe', etag: 'e1' },
});

describe('a run that writes on the real disk', () => {
  it('looks at its lock in front of its first write', async () => {
    const [kb, folder] = [join(root, 'kb'), join(root, 'kb', 'To Do', 'Tasks')];
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, '.sync-state.json'), serializeTodoState(emptyTodoState('list-1', 'Tasks')));
    const cursor = join(folder, '.sync-cursor.json');
    const seen: boolean[] = [];
    const deps = buildDeps(readConfig({ env: { KB_ROOT: kb }, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
      logger: createLoggerFake(),
      todo: createTodoReaderFake({ tasks: { 'list-1': [] } }),
      prompt: createPromptFake(),
      clock: createClockFake('2026-10-18T09:00:00Z'),
      beforeWrite: async () => {
        seen.push(existsSync(cursor));
      },
    });
    const done = await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false });

    expect(done.ok).toBe(true);
    expect(seen[0]).toBe(false);
    expect(seen.length).toBeGreaterThan(1);
  });

  it('looks at its lock in front of the first problem, and again in front of the end of the problem file', async () => {
    const kb = join(root, 'problems');
    const [plan, refused] = [planOf('plan-1', 'Tasks'), planOf('plan-2', 'Travel')];
    for (const one of [plan, refused]) {
      mkdirSync(join(kb, 'Planner', one.title), { recursive: true });
      writeFileSync(join(kb, 'Planner', one.title, '.sync-state.json'), serializePlanState(emptyPlanState(one)));
    }
    const looks: Array<ReadonlyMap<string, string>> = [];
    const deps = buildDeps(readConfig({ env: { KB_ROOT: kb }, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
      logger: createLoggerFake(),
      // Microsoft refuses the details of the second card, and every card of the second plan.
      plan: {
        ...createPlanReaderFake({ plans: [plan, refused], failDetailsOf: ['Budget'] }),
        tasks: async (id) => (id === plan.id ? ok([cardOf('Offsite'), cardOf('Budget')]) : err({ kind: 'permanent', status: 403, message: 'accessDenied' })),
      },
      prompt: createPromptFake(),
      clock: createClockFake('2026-10-18T09:00:00Z'),
      beforeWrite: async () => {
        looks.push(filesIn(kb));
      },
    });
    await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false });
    looks.push(filesIn(kb));

    // What changed from one look to the next: a problem file written with no look comes with the change before it.
    const steps = looks.slice(1).map((after, at) => [...after].filter(([path, text]) => looks[at]?.get(path) !== text).map(([path]) => basename(path)));
    expect(steps.filter((changed) => changed.includes('problems.jsonl'))).toEqual([['problems.jsonl'], ['problems.jsonl']]);
  });

  it('looks at its lock too in front of the last state of a source that stopped', async () => {
    const path = join(root, 'kb', 'Chats', '.sync-state.json');
    let [time, looks] = [0, 0];
    const now = (): number => (time += 10);
    const disk = createDisk(
      async () => {
        looks += 1;
      },
      join(root, 'kb')
    );
    const states = createPacedStates(disk.files, now);
    const none = (): void => undefined;
    const waits = createSourceWaits({ now, sleep: async () => undefined, every: () => none, silenceMs: 1e9, say: { wait: none, refused: none, alive: none, stop: none } });
    const save = async (text: string): Promise<unknown> => waits.onDisk(async () => states.save(path, () => text));

    const { done, saved } = await states.during(async () =>
      waits.source('chats', async () => {
        await save('first');
        await save('last');
        expect(readFileSync(path, 'utf8')).toBe('first');
        looks = 0;
        for (let asked = 0; asked < 3; asked += 1) await waits.pause(1e9);
        return 'went on';
      })
    );

    expect([done, saved.ok, readFileSync(path, 'utf8')]).toEqual([undefined, true, 'last']);
    expect(looks).toBe(2);
  });
});
