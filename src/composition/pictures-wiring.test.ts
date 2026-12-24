import { describe, expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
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
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const RUN: RunSyncInput = { command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false };
const MAIL_FILE = 'kb/Mailbox/threads/t/_linked/Costs.xlsx';
const GROUP_FILE = 'kb/Group inboxes/Leads/threads/t/_linked/Costs.xlsx';
const CHAT_FILE = 'kb/Chats/Offsite/2026-12-20/_linked/Costs.xlsx';

const threadWith = (file: string): unknown => ({
  folder: 't',
  conversationIds: ['c1'],
  file: 'note.md',
  messageIds: ['m1'],
  lastMessage: '2026-05-12T09:31:00Z',
  attachments: [],
  inlineImages: [],
  files: [file, `${file}.md`],
});

// The states that version 0.3.0 left, each with a workbook that has no pictures.
const STATES = {
  'kb/Mailbox/.sync-state.json': { version: 2, source: { kind: 'mailbox', id: 'me', name: 'Mailbox' }, threads: { t1: threadWith(MAIL_FILE) } },
  'kb/Group inboxes/Leads/.sync-state.json': { version: 1, source: { kind: 'group', id: 'g1', name: 'Leads' }, threads: { t1: threadWith(GROUP_FILE) } },
  'kb/Chats/.sync-state.json': {
    version: 1,
    source: { kind: 'chats', id: 'chats', name: 'Chats' },
    follow: 'all',
    zone: 'UTC',
    chats: {
      c1: {
        name: 'Offsite',
        folder: 'Offsite',
        kind: 'group',
        lastMessageAt: '',
        days: { '2026-12-20': { file: 'kb/Chats/Offsite/2026-12-20.md', hash: 'h', messages: 1, held: [CHAT_FILE, `${CHAT_FILE}.md`] } },
      },
    },
  },
};

const holding = (): FilesFake => {
  const states = Object.fromEntries(Object.entries(STATES).map(([path, state]) => [path, JSON.stringify(state)]));
  const cards = Object.fromEntries([MAIL_FILE, GROUP_FILE, CHAT_FILE].flatMap((file) => [[file, 'raw'] as const, [`${file}.md`, '# Costs\n'] as const]));
  return createFilesFake({ directories: { kb: ['Mailbox', 'Group inboxes', 'Chats'], 'kb/Group inboxes': ['Leads'] }, texts: { ...states, ...cards } });
};

const update = async (files: FilesFake, dryRun = false, over: Partial<RunSyncInput> = {}): Promise<ReadonlyArray<string>> => {
  const read: string[] = [];
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files,
    prompt: createPromptFake([]),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake(),
    reader: createDriveReaderFake(),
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
    api: {
      graph: {},
      fs: {},
      sleep: async () => undefined,
      commands: {
        'extract-local-file-images': {
          execute: async () => ok({}),
          executeLocal: async (_fs, params) => {
            read.push(params['path'] ?? '');
            return ok({ count: 1, media: [{ path: 'xl/media/image1.png', base64: 'AQI=' }] });
          },
        },
      },
    },
  });
  await deps.runSync({ ...RUN, dryRun, ...over });
  return read;
};

describe('the wired update of a knowledge base that version 0.3.0 wrote', () => {
  it('takes the pictures of the workbooks of mails, group inboxes and chats out of the files on the disk, one time', async () => {
    const files = holding();

    expect([...(await update(files))].toSorted((left, right) => left.length - right.length)).toEqual([MAIL_FILE, CHAT_FILE, GROUP_FILE]);
    for (const file of [MAIL_FILE, CHAT_FILE]) expect(files.written.get(`${file}.md`)).toContain('![image-01.png](./Costs.xlsx.media/image-01.png)');
    expect(await update(files)).toStrictEqual([]);
  });

  it('looks at no file of a copy that this version writes from its start', async () => {
    const files = createFilesFake();
    await update(files, false, { command: 'sync', mailbox: true, chats: true });
    await update(files, false, { command: 'sync', groupId: 'g1' });
    const states = Object.keys(STATES).map((path) => JSON.parse(files.written.get(path) ?? '{}'));

    expect(states.map((state) => state.picturesBrought)).toEqual([true, true, true]);
  });

  it('names a file that no report has yet in the report of the run, one time, and a dry run leaves it to the next one', async () => {
    const path = 'kb/Mailbox/.sync-state.json';
    const large = { path: 'Mailbox/threads/t/_linked/Costs.xlsx', reason: 'its pictures were left in the file' };
    const files = holding();
    await files.writeText(path, JSON.stringify({ ...STATES[path], picturesBrought: true, picturesToName: { skipped: [large], givenUp: [] } }));

    await update(files, true);
    expect(files.written.get(path)).toContain('picturesToName');
    await update(files);
    expect(files.written.get('kb/_sync-report.md')).toContain(large.reason);
    expect(files.written.get(path)).not.toContain('picturesToName');
    await update(files);
    expect(files.written.get('kb/_sync-report.md')).not.toContain(large.reason);
  });

  it('keeps the name of a file when the report of the run could not be written', async () => {
    const path = 'kb/Mailbox/.sync-state.json';
    const picturesToName = { skipped: [{ path: 'Mailbox/threads/t/_linked/Costs.xlsx', reason: 'large' }], givenUp: [] };
    const state = JSON.stringify({ ...STATES[path], picturesBrought: true, picturesToName });
    const files = createFilesFake({ directories: { kb: ['Mailbox'] }, texts: { [path]: state }, failWritesMatching: 'kb/_sync-report.md' });

    await update(files);

    expect(files.written.has('kb/_sync-report.md')).toBe(false);
    expect(JSON.parse(files.written.get(path) ?? '')).toMatchObject({ picturesToName });
  });

  it('writes nothing and reads no file in a dry run', async () => {
    const files = holding();

    expect(await update(files, true)).toStrictEqual([]);
    expect(files.binary.size).toBe(0);
  });
});
