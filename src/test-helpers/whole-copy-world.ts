// The wired program over one source of each kind, each with one item, on a disk that lists its folders itself.
import { buildDeps } from '../composition/build-deps.ts';
import { readConfig } from '../composition/config.ts';
import { err, ok } from '../domain/result.ts';
import type { DriveReader } from '../use-cases/ports/drive-reader.ts';
import type { DiskFile } from '../use-cases/ports/prune-disk.ts';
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
// The id of a site, and of a library in it, in the form of Microsoft: the second holds the same two ids as the first.
const guid = (digit: string): string => [8, 4, 4, 4, 12].map((length) => digit.repeat(length)).join('-');
const siteId = (digit: string): string => `contoso.sharepoint.com,${guid(digit)},${guid('c')}`;
export const libraryId = (name: string, digit = 'a'): string =>
  `b!${Buffer.concat([Buffer.from(digit.repeat(32) + 'c'.repeat(32), 'hex'), Buffer.from(name.padEnd(16))]).toString('base64url')}`;

const SITE = { id: siteId('a'), name: 'Papers', webUrl: 'https://contoso.sharepoint.com/sites/papers' };
const GROUP = { id: 'g1', name: 'Finance', mail: 'finance@example.com' };
// Another source of each kind that can have the name of the first one.
const TWIN_SITE = { id: siteId('b'), name: 'Papers', webUrl: 'https://contoso.sharepoint.com/sites/papers-2' };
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

// What Microsoft says of the two sources of each name: the day of the last change in the second one, how each of them is
// called, and which of them its lists give, in which order.
export type Said = {
  readonly edited: string;
  readonly called: (name: string, which: 'first' | 'second') => string;
  readonly listed: <T>(both: ReadonlyArray<T>) => ReadonlyArray<T>;
  // One on which each save of a record is slow, so that the next one waits.
  readonly saveClock?: () => number;
};

const AS_MADE: Said = { edited: DAY, called: (name) => name, listed: (both) => both };

// Three libraries, of which two are chosen. The twin has one.
const libraries = ({ edited, called, listed }: Said): DriveReader => {
  const file = { id: 'i1', name: 'Plan.pdf', kind: 'file' as const, size: 10, path: 'Plan.pdf', lastModified: DAY, cTag: 'c1', webUrl: '' };
  const files = new Map([
    [libraryId('Documents'), [file]],
    [libraryId('Specs'), [{ ...file, id: 'i3', name: '_Draft.pdf', path: '_Draft.pdf' }]],
    [libraryId('Documents', 'b'), [{ ...file, id: 'i2', name: 'Other.pdf', path: 'Other.pdf', lastModified: edited, cTag: edited }]],
  ]);
  const fake = createDriveReaderFake({
    sites: listed([
      { ...SITE, name: called(SITE.name, 'first') },
      { ...TWIN_SITE, name: called(TWIN_SITE.name, 'second') },
    ]),
    drives: ['Documents', 'Specs', 'Not chosen'].map((name) => ({ id: libraryId(name), name })),
  });
  return {
    ...fake,
    listDrives: async (site) => (site === TWIN_SITE.id ? ok([{ id: libraryId('Documents', 'b'), name: 'Documents' }]) : fake.listDrives(site)),
    delta: async ({ driveId }) => ok({ items: files.get(driveId) ?? [], skipped: 0, deltaLink: `cursor of ${driveId}` }),
    deltaFrom: async (cursor) =>
      ok({ items: (files.get(cursor.slice('cursor of '.length)) ?? []).filter(({ lastModified }) => lastModified !== DAY), skipped: 0, deltaLink: cursor }),
  };
};

// Every file of the disk, as a prune lists them.
const filesIn = (files: Files, folder: string): ReadonlyArray<DiskFile> => {
  const texts = 'written' in files && files.written instanceof Map ? [...files.written.keys()] : [];
  return texts.filter((path) => path.startsWith(`${folder}/`)).map((path) => ({ path, size: 1, modified: DAY }));
};

const wired = (files: Files, now: string, said: Said): { readonly runSync: RunSync; readonly shown: ReadonlyArray<string> } => {
  const prompt = createPromptFake([]);
  const { edited, called, listed, saveClock } = said;
  const { runSync } = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files,
    tree: async (folder) => ok(filesIn(files, folder)),
    prompt,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake(now),
    reader: libraries(said),
    mail: createMailReaderFake({
      folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }],
      pages: [{ messages: [MAIL], skipped: 0, deltaLink: 'cursor' }],
      conversations: { c1: [MAIL] },
      bodies: { m1: 'The budget is ready.' },
    }),
    group: createGroupReaderFake({
      groups: listed([
        { ...GROUP, name: called(GROUP.name, 'first') },
        { ...GROUP, id: 'g2', name: called(GROUP.name, 'second') },
      ]),
      threads: {
        g1: [{ id: 'c1', topic: 'Budget', lastDelivered: DAY, hasAttachments: false }],
        g2: [{ id: 'c2', topic: 'Other', lastDelivered: edited, hasAttachments: false }],
      },
      conversations: { 'g1|c1': [MAIL], 'g2|c2': [{ ...MAIL, id: 'm2', conversationId: 'c2', subject: 'Other', received: edited }] },
      bodies: { m1: 'The budget is ready.', m2: 'Another one.' },
    }),
    todo: createTodoReaderFake({
      lists: listed([
        { id: 'l1', name: called('Tasks', 'first') },
        { id: 'l2', name: called('Tasks', 'second') },
      ]),
      tasks: {
        l2: [{ ...TODO, id: 't9', title: 'Other', notes: edited, lastModified: edited }],
        l1: [TODO, { ...TODO, id: 't2', title: 'Write' }, { ...TODO, id: 't3', title: 'Read' }],
      },
    }),
    team: createTeamReaderFake({
      teams: listed([
        { id: 'team', name: called('Leads', 'first') },
        { id: 'team-2', name: called('Leads', 'second') },
      ]),
      channels: { team: [{ id: 'c1', name: 'General' }], 'team-2': [{ id: 'c2', name: 'General' }] },
      posts: {
        c1: [{ id: 'a', subject: 'Launch', author: 'Jane Doe', created: DAY, lastModified: DAY, deleted: false, webUrl: '', preview: '' }],
        c2: [{ id: 'z', subject: 'Other', author: 'Jane Doe', created: DAY, lastModified: edited, deleted: false, webUrl: '', preview: '' }],
      },
      deltaLinks: { c1: 'cursor', c2: 'cursor' },
      markdown: { a: 'We launch.', z: edited },
    }),
    people: createPeopleReaderFake({
      members: { team: ['jane', 'ben'].map((userId) => ({ userId, name: userId })) },
      profiles: { jane: JANE, ben: { ...JANE, id: 'ben', name: 'Ben Roe' } },
    }),
    calendar: createCalendarReaderFake({ changes: [{ id: 'e1', removed: false }], deltaLink: 'cursor', events: { e1: EVENT } }),
    notebook: createNotebookReaderFake({
      notebooks: listed([
        { id: 'nb', name: called('Notes', 'first'), webUrl: '', site: { id: SITE.id, name: 'Papers' } },
        { id: 'nb-2', name: called('Notes', 'second'), webUrl: '', site: { id: SITE.id, name: 'Papers' } },
      ]),
      sections: { nb: [{ id: 's', name: 'Meetings', group: '' }], 'nb-2': [{ id: 's2', name: 'Meetings', group: '' }] },
      pages: {
        s: [{ id: 'a', title: 'Kick-off', created: DAY, lastModified: DAY, webUrl: '' }],
        s2: [{ id: 'b', title: 'Other', created: DAY, lastModified: edited, webUrl: '' }],
      },
      markdown: { a: 'We start.', b: 'Another one.' },
    }),
    list: createListReaderFake({
      lists: {
        [SITE.id]: [{ id: 'l1', name: 'Issues', description: '', webUrl: '', template: 'genericList', hidden: false }],
        [TWIN_SITE.id]: [{ id: 'l2', name: 'Other', description: '', webUrl: '', template: 'genericList', hidden: false }],
      },
      columns: Object.fromEntries(['l1', 'l2'].map((id) => [id, [{ name: 'Title', label: 'Title', hidden: false, readOnly: false }]])),
      rows: { l1: [], l2: [{ id: '1', lastModified: edited, webUrl: '', fields: { Title: edited } }] },
    }),
    plan: createPlanReaderFake({
      plans: listed([
        { id: 'p1', title: called('Move', 'first'), groupId: 'g1' },
        { id: 'p2', title: called('Move', 'second'), groupId: 'g1' },
      ]),
      buckets: Object.fromEntries(['p1', 'p2'].map((id) => [id, [{ id: 'b1', name: 'To do', orderHint: '1' }]])),
      tasks: { p1: [CARD], p2: [{ ...CARD, id: 't2', title: 'Other', etag: edited }] },
      details: { t2: { description: edited, checklist: [], references: [], etag: 'd1' }, t1: { description: 'Two rooms.', checklist: [], references: [], etag: 'd1' } },
    }),
    chat: createChatReaderFake({
      chats: [{ id: 'chat', kind: 'group', topic: 'Budget', members: [], lastMessageAt: DAY }],
      messages: { chat: [{ id: 'm1', author: 'Jane Doe', sent: DAY, text: 'The budget is ready.', files: [], pictures: 0, webUrl: '' }] },
    }),
    api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
    ...(saveClock === undefined ? {} : { saveClock }),
  });
  return { runSync, shown: prompt.shown };
};

const RUN: RunSyncInput = { command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false };

const EVERY: RunSyncInput = {
  ...{ ...RUN, command: 'sync', mailbox: true, calendar: true, people: true, chats: true, siteId: SITE.id, driveIds: [libraryId('Documents'), libraryId('Specs')], groupId: 'g1' },
  ...{ todoListId: 'l1', teamId: 'team', notebookId: 'nb', listsSite: SITE.id, planId: 'p1' },
};

export type Ran = { readonly outcome: Awaited<ReturnType<RunSync>>; readonly shown: string };

const running = async (files: Files, now: string, input: RunSyncInput, said: Partial<Said> = {}): Promise<Ran> => {
  const { runSync, shown } = wired(files, now, { ...AS_MADE, ...said });
  const outcome = await runSync(input);
  return { outcome, shown: shown.join('\n') };
};

export const NEXT_DAY = '2026-09-11T10:00:00Z';

export const update = async (files: Files, now = NEXT_DAY, more: Partial<RunSyncInput> = {}): Promise<Ran> => running(files, now, { ...RUN, people: true, ...more });

// What a person does who chooses every source again.
export const chooseAll = async (files: Files, now = NEXT_DAY, said: Partial<Said> = {}): Promise<Ran> => running(files, now, EVERY, said);

// One source by its id, as a person names it.
export const choose = async (files: Files, input: Partial<RunSyncInput>, now = NEXT_DAY, said: Partial<Said> = {}): Promise<Ran> =>
  running(files, now, { ...RUN, command: 'sync', ...input }, said);

export const updateSaying = async (files: Files, said: Partial<Said>, now = NEXT_DAY): Promise<Ran> => running(files, now, { ...RUN, people: true }, said);

export type Twin = { readonly kind: string; readonly folder: string; readonly first: Partial<RunSyncInput>; readonly second: Partial<RunSyncInput> };

// Two sources of one name, for each kind that can have them.
export const TWINS: ReadonlyArray<Twin> = [
  {
    kind: 'site',
    folder: 'kb/SharePoint sites/Papers',
    first: { siteId: SITE.id, driveIds: [libraryId('Documents')] },
    second: { siteId: TWIN_SITE.id, driveIds: [libraryId('Documents', 'b')] },
  },
  { kind: 'notebook', folder: 'kb/OneNote/Notes', first: { notebookId: 'nb' }, second: { notebookId: 'nb-2' } },
  { kind: 'group', folder: 'kb/Group inboxes/Finance', first: { groupId: 'g1' }, second: { groupId: 'g2' } },
  { kind: 'todo', folder: 'kb/To Do/Tasks', first: { todoListId: 'l1' }, second: { todoListId: 'l2' } },
  { kind: 'team', folder: 'kb/Teams/Leads', first: { teamId: 'team' }, second: { teamId: 'team-2' } },
  { kind: 'lists', folder: 'kb/SharePoint lists/Papers', first: { listsSite: SITE.id }, second: { listsSite: TWIN_SITE.id } },
  { kind: 'plan', folder: 'kb/Planner/Move', first: { planId: 'p1' }, second: { planId: 'p2' } },
];

// A copy of all of them, made one day before.
export const wholeCopy = async (): Promise<FilesFake> => {
  const files = withFolders(createFilesFake());
  await chooseAll(files, '2026-09-10T10:00:00Z');
  return files;
};
