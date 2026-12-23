import { describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createListReaderFake } from '../test-helpers/list-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createPeopleReaderFake } from '../test-helpers/people-reader-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const TEAM_STATE = JSON.stringify({
  version: 1,
  source: { kind: 'team', id: 'team-1', name: 'Contoso' },
  lastRun: '2026-12-01T00:00:00Z',
  channels: { 'channel-1': { name: 'General', posts: {} } },
});

// The guard of src/test-helpers/no-token-preload.ts, held for a test that forgets a fake. Without the guard, the first case fails
// and the second one stops before its update: it must never be the one that starts the helper of a real sign-in.
const NO_HELPER = /[/\\]ask-marcel-no-home-\d+[/\\]no-token-helper$/;

const guard = (): string => {
  const helper = process.env['ASKMARCEL_TOKEN_COMMAND'] ?? '';
  expect(helper).toMatch(NO_HELPER);
  expect(existsSync(helper)).toBe(false);
  return helper;
};

describe('a test never gets a real token', () => {
  it('the token helper is a program that does not exist, no variable holds a token, and the home folder is not a real one', () => {
    const helper = guard();

    expect(Object.keys(process.env).filter((name) => name.startsWith('ASKMARCEL_TOKEN_'))).toEqual(['ASKMARCEL_TOKEN_COMMAND']);
    expect([process.env['HOME'], process.env['USERPROFILE']].map((home) => helper.startsWith(`${home}`) && !existsSync(`${home}`))).toEqual([true, true]);
  });

  it('a full update with one reader that has no fake stops with no token, and names the program that did not start', async () => {
    const helper = guard();
    const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: '', machineTimezone: 'UTC' }), {
      files: createFilesFake({ directories: { kb: ['Teams'], 'kb/Teams': ['Contoso'] }, texts: { 'kb/Teams/Contoso/.sync-state.json': TEAM_STATE } }),
      logger: createLoggerFake(),
      reader: createDriveReaderFake(),
      mail: createMailReaderFake(),
      group: createGroupReaderFake(),
      todo: createTodoReaderFake(),
      people: createPeopleReaderFake(),
      calendar: createCalendarReaderFake(),
      chat: createChatReaderFake(),
      notebook: createNotebookReaderFake(),
      list: createListReaderFake(),
      plan: createPlanReaderFake(),
      prompt: createPromptFake(),
      clock: createClockFake(),
    });

    const ran = await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false });

    expect(ran).toMatchObject({ ok: false, error: { cause: 'auth' } });
    expect(ran.ok ? '' : ran.error.message).toContain(`The token helper ${helper} could not be started`);
  });
});
