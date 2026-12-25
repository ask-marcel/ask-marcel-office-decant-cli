// The wired program over one source of each kind, each with one item, on a disk that lists its folders itself.
import { buildDeps } from '../composition/build-deps.ts';
import { readConfig } from '../composition/config.ts';
import { err, ok } from '../domain/result.ts';
import type { DriveReader } from '../use-cases/ports/drive-reader.ts';
import type { Files } from '../use-cases/ports/files.ts';
import type { RunSync, RunSyncInput } from '../use-cases/run-sync.ts';
import { createCalendarReaderFake } from './calendar-reader-fake.ts';
import { createChatReaderFake } from './chat-reader-fake.ts';
import { createClockFake } from './clock-fake.ts';
import { createDriveReaderFake } from './drive-reader-fake.ts';
import { createFilesFake } from './files-fake.ts';
import type { FilesFake } from './files-fake.ts';
import { createGroupReaderFake } from './group-reader-fake.ts';
import { createListReaderFake } from './list-reader-fake.ts';
import { createLoggerFake } from './logger-fake.ts';
import { createMailReaderFake } from './mail-reader-fake.ts';
import { createNotebookReaderFake } from './notebook-reader-fake.ts';
import { createPeopleReaderFake } from './people-reader-fake.ts';
import { createPlanReaderFake } from './plan-reader-fake.ts';
import { createProgressFake } from './progress-fake.ts';
import { createPromptFake } from './prompt-fake.ts';
import { createTeamReaderFake } from './team-reader-fake.ts';
import { createTodoReaderFake } from './todo-reader-fake.ts';

const DAY = '2026-09-08T09:00:00Z';
const SITE = { id: 's1', name: 'Papers', webUrl: 'https://contoso.sharepoint.com/sites/papers' };
const GROUP = { id: 'g1', name: 'Finance', mail: 'finance@example.com' };
const MAIL = {
  id: 'm1',
  conversationId: 'c1',
  subject: 'Budget',
  received: DAY,
  hasAttachments: false,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
};
const JANE = { id: 'jane', name: 'Jane Doe', title: '', department: '', email: '', phones: [], office: '', enabled: true, member: true, manager: undefined };
const EVENT = {
  ...{
    id: 'e1',
    subject: 'Offsite',
    kind: 'singleInstance' as const,
    start: DAY,
    end: DAY,
    allDay: false,
    cancelled: false,
    organizer: undefined,
    attendees: [],
    location: '',
    joinUrl: '',
  },
  ...{ webLink: '', recurrence: '', response: 'accepted', categories: [], hasAttachments: false, lastModified: DAY, body: 'Bring your plan.' },
};
const CARD = {
  ...{ id: 't1', title: 'Book', bucketId: 'b1', orderHint: '1', percentComplete: 0, priority: 5, start: '', due: '', completed: '', created: DAY },
  ...{ assigneeIds: [], labels: [], createdBy: '', etag: 'e1' },
};
const TODO = {
  ...{ id: 't1', title: 'Call', status: 'notStarted', importance: 'normal', notes: 'Ask Ben.', created: DAY, lastModified: DAY, due: '', completed: '' },
  ...{ categories: [], steps: [], links: [] },
};

export type KindOfCopy = { readonly name: string; readonly folder: string; readonly note: string; readonly label: string };

// Each source by its folder, with the note that it holds.
export const COPIED: ReadonlyArray<KindOfCopy> = [
  { name: 'the mailbox', folder: 'kb/Mailbox', note: 'Budget', label: 'Mailbox' },
  { name: 'the calendar', folder: 'kb/Calendar', note: 'Offsite', label: 'Calendar' },
  { name: 'the chats', folder: 'kb/Chats', note: '2026-09-08', label: 'Chats' },
  { name: 'the people', folder: 'kb/People', note: 'Jane Doe', label: 'People' },
  { name: 'a site', folder: 'kb/SharePoint sites/Papers', note: 'Plan.pdf', label: 'Papers' },
  { name: 'a group inbox', folder: 'kb/Group inboxes/Finance', note: 'Budget', label: 'Finance (group inbox)' },
  { name: 'a To Do list', folder: 'kb/To Do/Tasks', note: 'Call', label: 'Tasks' },
  { name: 'a team', folder: 'kb/Teams/Leads', note: 'Launch', label: 'Leads' },
  { name: 'a notebook', folder: 'kb/OneNote/Notes', note: 'Kick-off', label: 'Notes' },
  { name: 'the lists of a site', folder: 'kb/SharePoint lists/Papers', note: 'Issues', label: 'Papers (lists)' },
  { name: 'a plan', folder: 'kb/Planner/Move', note: 'Book', label: 'Move' },
];

// A disk names the folders that its files are in, and gives the bytes of a text.
export const withFolders = (disk: FilesFake): FilesFake => ({
  ...disk,
  listDirectoryNames: async (path) => {
    const inside = [...disk.written.keys(), ...disk.binary.keys()].filter((one) => one.startsWith(`${path}/`)).map((one) => one.slice(path.length + 1).split('/'));
    const names = [...new Set(inside.flatMap(([name = '', ...rest]) => (rest.length === 0 ? [] : [name])))];
    return inside.length === 0 ? err({ kind: 'not-found', path, message: 'no such folder' }) : ok(names);
  },
  readBytes: async (path) => {
    const text = disk.written.get(path);
    return text === undefined ? disk.readBytes(path) : ok(new TextEncoder().encode(text));
  },
});

// Three libraries, of which two are chosen. Only the first one holds a file.
const libraries = (): DriveReader => {
  const file = { id: 'i1', name: 'Plan.pdf', kind: 'file' as const, size: 10, path: 'Plan.pdf', lastModified: DAY, cTag: 'c1', webUrl: '' };
  const fake = createDriveReaderFake({ sites: [SITE], drives: ['Documents', 'Specs', 'Not chosen'].map((name) => ({ id: `b!${name}`, name })) });
  return { ...fake, delta: async ({ driveId }) => ok({ items: driveId === 'b!Documents' ? [file] : [], skipped: 0, deltaLink: 'cursor' }) };
};

const wired = (files: Files, now: string): { readonly runSync: RunSync; readonly shown: ReadonlyArray<string> } => {
  const prompt = createPromptFake([]);
  const { runSync } = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files,
    prompt,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake(now),
    reader: libraries(),
    mail: createMailReaderFake({
      folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }],
      pages: [{ messages: [MAIL], skipped: 0, deltaLink: 'cursor' }],
      conversations: { c1: [MAIL] },
      bodies: { m1: 'The budget is ready.' },
    }),
    group: createGroupReaderFake({
      groups: [GROUP],
      threads: { g1: [{ id: 'c1', topic: 'Budget', lastDelivered: DAY, hasAttachments: false }] },
      conversations: { 'g1|c1': [MAIL] },
      bodies: { m1: 'The budget is ready.' },
    }),
    todo: createTodoReaderFake({ lists: [{ id: 'l1', name: 'Tasks' }], tasks: { l1: [TODO, { ...TODO, id: 't2', title: 'Write' }, { ...TODO, id: 't3', title: 'Read' }] } }),
    team: createTeamReaderFake({
      teams: [{ id: 'team', name: 'Leads' }],
      channels: { team: [{ id: 'c1', name: 'General' }] },
      posts: { c1: [{ id: 'a', subject: 'Launch', author: 'Jane Doe', created: DAY, lastModified: DAY, deleted: false, webUrl: '', preview: '' }] },
      deltaLinks: { c1: 'cursor' },
      markdown: { a: 'We launch.' },
    }),
    people: createPeopleReaderFake({
      members: { team: ['jane', 'ben'].map((userId) => ({ userId, name: userId })) },
      profiles: { jane: JANE, ben: { ...JANE, id: 'ben', name: 'Ben Roe' } },
    }),
    calendar: createCalendarReaderFake({ changes: [{ id: 'e1', removed: false }], deltaLink: 'cursor', events: { e1: EVENT } }),
    notebook: createNotebookReaderFake({
      notebooks: [{ id: 'nb', name: 'Notes', webUrl: '', site: { id: 's1', name: 'Papers' } }],
      sections: { nb: [{ id: 's', name: 'Meetings', group: '' }] },
      pages: { s: [{ id: 'a', title: 'Kick-off', created: DAY, lastModified: DAY, webUrl: '' }] },
      markdown: { a: 'We start.' },
    }),
    list: createListReaderFake({
      lists: { s1: [{ id: 'l1', name: 'Issues', description: '', webUrl: '', template: 'genericList', hidden: false }] },
      columns: { l1: [{ name: 'Title', label: 'Title', hidden: false, readOnly: false }] },
      rows: { l1: [] },
    }),
    plan: createPlanReaderFake({
      plans: [{ id: 'p1', title: 'Move', groupId: 'g1' }],
      buckets: { p1: [{ id: 'b1', name: 'To do', orderHint: '1' }] },
      tasks: { p1: [CARD] },
      details: { t1: { description: 'Two rooms.', checklist: [], references: [], etag: 'd1' } },
    }),
    chat: createChatReaderFake({
      chats: [{ id: 'chat', kind: 'group', topic: 'Budget', members: [], lastMessageAt: DAY }],
      messages: { chat: [{ id: 'm1', author: 'Jane Doe', sent: DAY, text: 'The budget is ready.', files: [], pictures: 0, webUrl: '' }] },
    }),
    api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
  });
  return { runSync, shown: prompt.shown };
};

const RUN: RunSyncInput = { command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false };

const EVERY: RunSyncInput = {
  ...{ ...RUN, command: 'sync', mailbox: true, calendar: true, people: true, chats: true, siteId: 's1', driveIds: ['b!Documents', 'b!Specs'], groupId: 'g1' },
  ...{ todoListId: 'l1', teamId: 'team', notebookId: 'nb', listsSite: 's1', planId: 'p1' },
};

export type Ran = { readonly outcome: Awaited<ReturnType<RunSync>>; readonly shown: string };

const running = async (files: Files, now: string, input: RunSyncInput): Promise<Ran> => {
  const { runSync, shown } = wired(files, now);
  const outcome = await runSync(input);
  return { outcome, shown: shown.join('\n') };
};

export const NEXT_DAY = '2026-09-11T10:00:00Z';

export const update = async (files: Files, now = NEXT_DAY, more: Partial<RunSyncInput> = {}): Promise<Ran> => running(files, now, { ...RUN, people: true, ...more });

// What a person does who chooses every source again.
export const chooseAll = async (files: Files, now = NEXT_DAY): Promise<Ran> => running(files, now, EVERY);

// A copy of all of them, made one day before.
export const wholeCopy = async (): Promise<FilesFake> => {
  const files = withFolders(createFilesFake());
  await chooseAll(files, '2026-09-10T10:00:00Z');
  return files;
};
