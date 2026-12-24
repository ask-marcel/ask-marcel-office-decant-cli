import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import { serializeRefusedLinks } from '../domain/refused-link.ts';
import type { RefusedLink } from '../domain/refused-link.ts';
import type { GraphErrorShape } from '../infra/drive-reader-marcel.ts';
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

// One update of a knowledge base with these files, on a drive that refuses every file with this answer.
const updated = async (
  texts: Readonly<Record<string, string>>,
  answer: GraphErrorShape
): Promise<{ readonly asked: ReadonlyArray<string>; readonly waits: ReadonlyArray<number> }> => {
  const waits: number[] = [];
  const asked: string[] = [];
  const folders = [...new Set(Object.keys(texts).map((path) => path.split('/')[1] ?? ''))];
  const deps = buildDeps(CONFIG, {
    files: createFilesFake({ directories: { kb: folders }, texts }),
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
            return err(answer);
          },
        },
      },
    },
  });

  await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false });
  return { asked, waits };
};

const refusedOf = (where: string, itemId: string): RefusedLink => ({ where, link: { driveId: 'b!one', itemId }, days: 1, asked: '2026-01-01' });
const mailbox = (ids: ReadonlyArray<string>): string => serializeMailboxState({ ...emptyMailboxState(), threads: Object.fromEntries(ids.map((id) => [id, recordOf(id)])) });

describe('the wired run, when linked files were refused before', () => {
  it('asks for three of them without a wait when Microsoft is busy, and leaves the rest for the next run', async () => {
    const { asked, waits } = await updated(
      { 'kb/Mailbox/.sync-state.json': mailbox(THREADS), 'kb/Mailbox/.refused-links.json': serializeRefusedLinks(THREADS.map((id) => refusedOf(id, id))) },
      { type: 'api_error', status: 429, message: 'TooManyRequests' }
    );

    expect(asked).toEqual(['t1', 't2', 't3']);
    expect(waits).toStrictEqual([]);
  });

  it('asks one time for a file that a mail and a chat link to', async () => {
    const day = '2026-01-01';
    const chat = {
      name: 'Budget',
      folder: 'Budget',
      kind: 'group' as const,
      lastMessageAt: `${day}T08:00:00Z`,
      days: { [day]: { file: 'kb/Chats/Budget/2026-01-01.md', hash: 'h', messages: 1 } },
    };
    const { asked } = await updated(
      {
        'kb/Mailbox/.sync-state.json': mailbox(['t1']),
        'kb/Mailbox/.refused-links.json': serializeRefusedLinks([refusedOf('t1', 'shared')]),
        'kb/Chats/.sync-state.json': serializeChatsState({ ...emptyChatsState(), chats: { c1: chat } }),
        'kb/Chats/.refused-links.json': serializeRefusedLinks([refusedOf(`c1/${day}`, 'shared'), refusedOf(`c1/${day}`, 'own')]),
      },
      { type: 'api_error', status: 403, message: 'accessDenied' }
    );

    expect([...asked].sort(compareText)).toEqual(['own', 'shared']);
  });
});
