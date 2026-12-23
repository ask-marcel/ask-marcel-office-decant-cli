import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import { serializeRefusedLinks } from '../domain/refused-link.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createListReaderFake } from '../test-helpers/list-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createPeopleReaderFake } from '../test-helpers/people-reader-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const THREADS = ['t1', 't2', 't3', 't4'];
const recordOf = (id: string): ThreadRecord => ({
  folder: id,
  conversationIds: [id],
  file: `threads/${id}/thread.md`,
  messageIds: [],
  lastMessage: '2026-01-01T08:00:00Z',
  attachments: [],
  inlineImages: [],
});
const CONFIG = readConfig({ env: {}, interactive: false, timezone: '', machineTimezone: 'UTC' });

describe('the wired run, when Microsoft is busy and linked files were refused before', () => {
  it('asks for three of them without a wait, and leaves the rest for the next run', async () => {
    const waits: number[] = [];
    const asked: string[] = [];
    const threads = Object.fromEntries(THREADS.map((id) => [id, recordOf(id)]));
    const refused = THREADS.map((id) => ({ where: id, link: { driveId: 'b!one', itemId: id }, days: 1, asked: '2026-01-01' }));
    const deps = buildDeps(CONFIG, {
      files: createFilesFake({
        directories: { kb: ['Mailbox'] },
        texts: {
          'kb/Mailbox/.sync-state.json': serializeMailboxState({ ...emptyMailboxState(), threads }),
          'kb/Mailbox/.refused-links.json': serializeRefusedLinks(refused),
        },
      }),
      logger: createLoggerFake(),
      mail: createMailReaderFake(),
      group: createGroupReaderFake(),
      todo: createTodoReaderFake(),
      people: createPeopleReaderFake(),
      chat: createChatReaderFake(),
      notebook: createNotebookReaderFake(),
      list: createListReaderFake(),
      plan: createPlanReaderFake(),
      team: createTeamReaderFake(),
      calendar: createCalendarReaderFake(),
      prompt: createPromptFake(),
      clock: createClockFake(),
      api: {
        graph: {},
        fs: {},
        sleep: async (ms) => {
          waits.push(ms);
        },
        commands: {
          'get-drive-item': {
            execute: async (_graph, params) => {
              asked.push(params['itemId'] ?? '');
              return err({ type: 'api_error', status: 429, message: 'TooManyRequests' });
            },
          },
        },
      },
    });

    await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false });

    expect(asked).toEqual(['t1', 't2', 't3']);
    expect(waits).toStrictEqual([]);
  });
});
