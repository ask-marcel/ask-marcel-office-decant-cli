import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import { threadRef } from '../domain/group-thread.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createListReaderFake } from '../test-helpers/list-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createPeopleReaderFake } from '../test-helpers/people-reader-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { message } from '../test-helpers/thread-harness.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import { buildDeps } from './build-deps.ts';
import type { DepOverrides } from './build-deps.ts';
import { readConfig } from './config.ts';

const RUN: RunSyncInput = { command: 'sync', driveIds: [], maxBytes: 50_000, concurrency: 1, dryRun: false };
const GROUP = { id: 'g1', name: 'Finance', mail: 'finance@example.com' };

const ITEM: DriveItem = {
  id: 'i1',
  name: 'Contract.pdf',
  kind: 'file',
  size: 100,
  path: 'Contract.pdf',
  lastModified: '2026-05-12T09:31:00Z',
  cTag: 'c1',
  webUrl: 'https://contoso.sharepoint.com/sites/x/Contract.pdf',
};

// Its next version arrives, and a password closes it.
const LOCKED: DriveReaderSeed = { items: { i1: { ...ITEM, cTag: 'c2' } }, failMarkdown: { kind: 'protected', message: 'pdf is password-protected' } };

// Two messages of one conversation, the second of which links nothing and makes the note be written again.
const seedOf = (conversation: string, answered: boolean): MailReaderSeed => {
  const first = message({ conversationId: conversation });
  const second = message({ id: 'm2', conversationId: conversation, received: '2026-05-13T09:31:00Z' });
  return {
    conversations: { [conversation]: answered ? [first, second] : [first] },
    bodies: { m1: 'See https://contoso.sharepoint.com/x', m2: 'Thanks' },
    links: { m1: [{ url: 'https://contoso.sharepoint.com/x', driveId: 'd1', itemId: 'i1', name: 'Contract.pdf' }] },
    folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }],
    pages: [{ messages: [answered ? second : first], skipped: 0, deltaLink: 'cursor' }],
  };
};

const run = async (files: FilesFake, input: Partial<RunSyncInput>, drive: DriveReaderSeed, overrides: Partial<DepOverrides>): Promise<void> => {
  await buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files,
    prompt: createPromptFake([]),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake(),
    reader: createDriveReaderFake(drive),
    mail: createMailReaderFake(),
    group: createGroupReaderFake(),
    todo: createTodoReaderFake(),
    team: createTeamReaderFake(),
    people: createPeopleReaderFake(),
    calendar: createCalendarReaderFake(),
    notebook: createNotebookReaderFake(),
    list: createListReaderFake(),
    plan: createPlanReaderFake(),
    chat: createChatReaderFake(),
    ...overrides,
  }).runSync({ ...RUN, ...input });
};

const asideIn = (files: FilesFake): ReadonlyArray<string> =>
  [...files.written].filter(([path, text]) => path.startsWith('kb/_archive/') && path.endsWith('/_linked/Contract.pdf.md') && text.includes('converted i1')).map(([path]) => path);

describe('the good copy of a linked file whose new version nobody can read, in the wired sync', () => {
  it('goes to the archive for a mail', async () => {
    const files = createFilesFake();
    await run(files, { mailbox: true }, { items: { i1: ITEM } }, { mail: createMailReaderFake(seedOf('conv', false)) });
    await run(files, { mailbox: true }, LOCKED, { mail: createMailReaderFake(seedOf('conv', true)) });

    expect(asideIn(files)).toHaveLength(1);
  });

  it('goes to the archive for a group post', async () => {
    const files = createFilesFake();
    const groupOf = (answered: boolean): Partial<DepOverrides> => {
      const lastDelivered = answered ? '2026-05-13T09:31:00Z' : '2026-05-12T09:31:00Z';
      const threads = { g1: [{ id: 'conv', topic: 'Contract', lastDelivered, hasAttachments: false }] };
      return { group: createGroupReaderFake({ groups: [GROUP], threads, ...seedOf(threadRef('g1', 'conv'), answered) }) };
    };
    await run(files, { groupId: 'g1' }, { items: { i1: ITEM } }, groupOf(false));
    await run(files, { groupId: 'g1' }, LOCKED, groupOf(true));

    expect(asideIn(files)).toHaveLength(1);
  });
});
