import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyTodoState, serializeTodoState } from '../domain/todo-state.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const root = mkdtempSync(join(tmpdir(), 'contoso-before-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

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
});
