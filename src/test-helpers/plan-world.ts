// The wired program over one plan with two cards, and a copy of version 0.3.0 of it.
import { buildDeps } from '../composition/build-deps.ts';
import { readConfig } from '../composition/config.ts';
import type { PlanTask } from '../domain/planner.ts';
import { ok } from '../domain/result.ts';
import type { Files } from '../use-cases/ports/files.ts';
import { changeState } from './change-state.ts';
import { createClockFake } from './clock-fake.ts';
import { createFilesFake } from './files-fake.ts';
import type { FilesFake } from './files-fake.ts';
import { createLoggerFake } from './logger-fake.ts';
import { createPlanReaderFake } from './plan-reader-fake.ts';
import { createProgressFake } from './progress-fake.ts';
import { createPromptFake } from './prompt-fake.ts';
import { archiveDays } from './repair-world.ts';

const PLAN = { id: 'p1', title: 'Offsite', groupId: 'g1' };
const PLAN_STATE = 'kb/Planner/Offsite/.sync-state.json';
export const PLAN_FOLDERS = { directories: { kb: ['Planner'], 'kb/Planner': ['Offsite'] } };

export type PlanTurn = {
  readonly day: string;
  readonly completed: string;
  readonly names: Readonly<Record<string, string>>;
  readonly command?: 'sync' | 'update';
  readonly saveClock?: () => number;
};

const taskOf = (id: string, title: string, completed: string): PlanTask => ({
  ...{ id, title, bucketId: 'b1', orderHint: id, percentComplete: 100, priority: 5, assigneeIds: ['u1'], labels: [], createdBy: 'Jane Doe', etag: 'e1' },
  ...{ start: '', due: completed, completed, created: '2026-12-01T09:00:00Z' },
});

// One run on a disk that can refuse, over what `held` keeps.
export const runPlan = async (held: FilesFake, disk: Files, { day, completed, names, command = 'update', ...pace }: PlanTurn): Promise<void> => {
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files: { ...disk, listDirectoryNames: async (path) => (path === 'kb/_archive' ? ok(archiveDays(held)) : disk.listDirectoryNames(path)) },
    runFolders: { appendText: disk.writeText, removeFolder: async () => ok(undefined) },
    ...{ prompt: createPromptFake([]), logger: createLoggerFake(), progress: createProgressFake(), clock: createClockFake(`2026-12-${day}T10:00:00Z`) },
    plan: createPlanReaderFake({
      plans: [PLAN],
      buckets: { p1: [{ id: 'b1', name: 'To do', orderHint: '1' }] },
      tasks: { p1: [taskOf('t1', 'Venue', completed), taskOf('t2', 'Food', completed)] },
      names,
    }),
    ...pace,
    api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
  });
  await deps.runSync({ command, driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false, ...(command === 'sync' ? { planId: 'p1' } : {}) });
};

// A plan as version 0.3.0 left it: the state says nothing of the names of people.
export const planOf030 = async ({ completed, names }: Pick<PlanTurn, 'completed' | 'names'>): Promise<FilesFake> => {
  const files = createFilesFake(PLAN_FOLDERS);
  await runPlan(files, files, { day: '20', completed, names, command: 'sync' });
  await changeState(files, PLAN_STATE, (text) => JSON.stringify(JSON.parse(text, (key, value: unknown) => (['unnamed', 'names'].includes(key) ? undefined : value))));
  return files;
};
