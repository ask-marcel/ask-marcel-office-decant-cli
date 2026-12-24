import { describe, expect, it } from 'bun:test';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createListReaderFake } from '../test-helpers/list-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createPeopleReaderFake } from '../test-helpers/people-reader-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const CUT = '---\noriginal: ./Offsite.eml\n---\n\nYes.\n\n[Quoted reply chain removed — pass --keep-quoted true to include it]\n';
const SITE = { id: 's1', name: 'Papers', webUrl: 'https://contoso.sharepoint.com/sites/papers' };

const FOLDERS = {
  Mailbox: 'kb/Mailbox',
  Leads: 'kb/Group inboxes/Leads',
  Chats: 'kb/Chats',
  Papers: 'kb/SharePoint sites/Papers',
} as const;
type Source = keyof typeof FOLDERS;

const mailOf = (source: Source): string => `${FOLDERS[source]}/files/Fwd/Offsite.eml`;
const filesOf = (source: Source): ReadonlyArray<string> => [mailOf(source), `${mailOf(source)}.md`];

const threadOf = (source: Source): unknown => ({
  folder: 't',
  conversationIds: ['c1'],
  file: 'note.md',
  messageIds: ['m1'],
  lastMessage: '2026-05-12T09:31:00Z',
  attachments: [],
  inlineImages: [],
  files: filesOf(source),
});

const DAY = { file: 'kb/Chats/Offsite/2026-12-20.md', hash: 'h', messages: 1, held: filesOf('Chats') };

// The states that version 0.3.0 left, each with a saved mail that carried a mail.
const STATES: Readonly<Record<Source, unknown>> = {
  Mailbox: { version: 2, source: { kind: 'mailbox', id: 'me', name: 'Mailbox' }, threads: { t1: threadOf('Mailbox') } },
  Leads: { version: 1, source: { kind: 'group', id: 'g1', name: 'Leads' }, threads: { t1: threadOf('Leads') } },
  Chats: {
    version: 1,
    source: { kind: 'chats', id: 'chats', name: 'Chats' },
    follow: 'all',
    zone: 'UTC',
    chats: { c1: { name: 'Offsite', folder: 'Offsite', kind: 'group', lastMessageAt: '', days: { '2026-12-20': DAY } } },
  },
  Papers: {
    version: 1,
    source: { kind: 'site', ...SITE },
    lastRun: '',
    drives: { d1: { name: 'Documents', deltaLink: 'c1', pending: [], items: { i1: { path: 'Fwd.eml', cTag: 'c1', outputs: filesOf('Papers') } }, retry: {}, folders: {} } },
  },
};

const SOURCES = Object.keys(FOLDERS) as ReadonlyArray<Source>;

const holding = (): FilesFake =>
  createFilesFake({
    directories: { kb: ['Mailbox', 'Group inboxes', 'Chats', 'SharePoint sites'], 'kb/Group inboxes': ['Leads'], 'kb/SharePoint sites': ['Papers'] },
    texts: Object.fromEntries(
      SOURCES.flatMap((source) => [
        [`${FOLDERS[source]}/.sync-state.json`, JSON.stringify(STATES[source])],
        [mailOf(source), 'raw'],
        [`${mailOf(source)}.md`, CUT],
      ])
    ),
  });

const update = async (files: FilesFake): Promise<string> => {
  const prompt = createPromptFake([]);
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files,
    prompt,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake(),
    reader: createDriveReaderFake({ sites: [SITE], drives: [{ id: 'd1', name: 'Documents' }] }),
    mail: createMailReaderFake(),
    group: createGroupReaderFake({ groups: [{ id: 'g1', name: 'Leads', mail: 'leads@example.com' }] }),
    todo: createTodoReaderFake(),
    team: createTeamReaderFake(),
    people: createPeopleReaderFake(),
    calendar: createCalendarReaderFake(),
    notebook: createNotebookReaderFake(),
    list: createListReaderFake(),
    plan: createPlanReaderFake(),
    chat: createChatReaderFake(),
    api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
  });
  await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false });
  return JSON.stringify(prompt);
};

describe('the wired update of a knowledge base with mails that 0.3.0 cut', () => {
  it('makes the mails that the files of each source carried whole from the disk, and says it one time', async () => {
    const files = holding();
    const first = await update(files);
    const second = await update(files);

    for (const source of SOURCES) {
      expect(files.written.get(`${mailOf(source)}.md`)).toContain(`converted ${mailOf(source)}`);
      expect(first).toContain(`1 file of ${source === 'Leads' ? 'Leads (group inbox)' : source}, copied before, lacked a part of its text or could not be read well.`);
    }
    expect(second).not.toContain('copied before');
  });
});
