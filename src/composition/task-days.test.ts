import { expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
import type { MarcelCommand } from '../infra/drive-reader-marcel.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const answering = (value: unknown): MarcelCommand => ({ execute: async () => ok(value) });

it('the zone of the knowledge base reaches the days of a Planner task', async () => {
  const files = createFilesFake({ directories: { kb: [] } });
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'Asia/Shanghai', machineTimezone: 'UTC' }), {
    files,
    logger: createLoggerFake(),
    prompt: createPromptFake([]),
    clock: createClockFake(),
    api: {
      graph: {},
      fs: {},
      commands: {
        'get-planner-plan': answering({ id: 'plan-1', title: 'Offsite' }),
        'list-planner-plans': answering({ value: [{ id: 'plan-1', title: 'Offsite' }] }),
        'list-plan-buckets': answering({ value: [] }),
        'list-plan-tasks': answering({ value: [{ id: 't', title: 'Book the venue', percentComplete: 100, completedDateTime: '2026-12-23T23:10:42Z' }] }),
        'get-planner-task-details': answering({ id: 't' }),
      },
    },
  });

  await deps.runSync({ command: 'sync', driveIds: [], planId: 'plan-1', maxBytes: 1000, concurrency: 1, dryRun: false });

  expect([...files.written].find(([path]) => path.endsWith('Book the venue.md'))?.[1]).toContain('completed: "2026-12-24"');
});
