import type { CalendarEvent } from '../domain/calendar-event.ts';
import { pictureMarker } from '../domain/chat-message.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createCalendarReaderFake } from './calendar-reader-fake.ts';
import { createChatReaderFake } from './chat-reader-fake.ts';
import { createClockFake } from './clock-fake.ts';
import { createDriveReaderFake } from './drive-reader-fake.ts';
import type { FilesFake } from './files-fake.ts';
import { createGroupReaderFake } from './group-reader-fake.ts';
import { createListReaderFake } from './list-reader-fake.ts';
import { createLoggerFake } from './logger-fake.ts';
import { createMailReaderFake } from './mail-reader-fake.ts';
import { createNotebookReaderFake } from './notebook-reader-fake.ts';
import { createPeopleReaderFake } from './people-reader-fake.ts';
import { createPlanReaderFake } from './plan-reader-fake.ts';
import { createProgressFake } from './progress-fake.ts';
import { createTeamReaderFake } from './team-reader-fake.ts';
import { createTodoReaderFake } from './todo-reader-fake.ts';
import { createConvertFile } from '../use-cases/convert-file.ts';
import type { LastTries } from '../use-cases/last-tries.ts';
import type { StepError } from '../use-cases/ports/step-error.ts';
import type { RenderThread } from '../use-cases/render-thread.ts';
import { createSyncCalendar } from '../use-cases/sync-calendar.ts';
import { createSyncChats } from '../use-cases/sync-chats.ts';
import { createSyncGroup } from '../use-cases/sync-group.ts';
import { createSyncLists } from '../use-cases/sync-lists.ts';
import { createSyncMailbox } from '../use-cases/sync-mailbox.ts';
import { createSyncNotebook } from '../use-cases/sync-notebook.ts';
import { createSyncPeople } from '../use-cases/sync-people.ts';
import { createSyncPlan } from '../use-cases/sync-plan.ts';
import { createSyncSite } from '../use-cases/sync-site.ts';
import type { SourceRun } from '../use-cases/sync-site.ts';
import { createSyncTeam } from '../use-cases/sync-team.ts';
import { createSyncTodo } from '../use-cases/sync-todo.ts';
import type { SyncTodoDeps } from '../use-cases/sync-todo.ts';

const CHANGED = '2026-09-08T09:00:00Z';
const MAX_BYTES = 1024 * 1024;

// The disk and the time of one run, and whether the source or the disk refuses the item in it. `first`
// is the only run in which the source names the item: the cursor goes past it.
export type Turn = { readonly files: FilesFake; readonly now: string; readonly refused: boolean; readonly first: boolean; readonly lastTries?: LastTries };

export type AskedSource = { readonly name: string; readonly run: (turn: Turn) => Promise<Result<SourceRun, StepError>>; readonly landed: string };

type Deps = Omit<SyncTodoDeps, 'reader'> & { readonly files: FilesFake; readonly timezone: string; readonly lastTries?: LastTries };

export const depsOf = (turn: Turn): Deps => ({
  files: turn.files,
  clock: createClockFake(turn.now),
  logger: createLoggerFake(),
  progress: createProgressFake(),
  kbRoot: 'kb',
  timezone: 'UTC',
  ...(turn.lastTries === undefined ? {} : { lastTries: turn.lastTries }),
});

// A disk that refuses the note of the item, and takes everything else.
const refusingNote = (turn: Turn, note: string): Turn => {
  const writeText: FilesFake['writeText'] = async (path, text) =>
    turn.refused && path.endsWith(note) ? err({ kind: 'write-failed', path, message: 'disk full' }) : turn.files.writeText(path, text);
  return { ...turn, files: { ...turn.files, writeText } };
};

const ITEM: DriveItem = {
  id: '01ABC',
  name: 'Plan.pdf',
  kind: 'file',
  size: 10,
  path: 'Plan.pdf',
  lastModified: CHANGED,
  cTag: 'c1',
  webUrl: 'https://tenant.sharepoint.com/Plan.pdf',
};

const libraryRun = (turn: Turn, item: DriveItem, broken: Parameters<typeof createDriveReaderFake>[0]): Promise<Result<SourceRun, StepError>> => {
  const deps = depsOf(turn);
  const images = { '01PIC': [{ path: 'xl/media/image1.png', bytes: new Uint8Array([1]) }] };
  const reader = createDriveReaderFake({ pages: [{ items: turn.first ? [item] : [], skipped: 0, deltaLink: 'cursor' }], images, ...(turn.refused ? broken : {}) });
  const syncSite = createSyncSite({ ...deps, reader, convertFile: createConvertFile({ ...deps, reader }) });
  return syncSite({ site: { id: 's1', name: 'Contoso', webUrl: '' }, drives: [{ id: 'b!one', name: 'Documents' }], maxBytes: MAX_BYTES, concurrency: 1, dryRun: false });
};

export const EVENT: CalendarEvent = {
  id: 'a',
  subject: 'Offsite',
  kind: 'singleInstance',
  start: CHANGED,
  end: CHANGED,
  allDay: false,
  cancelled: false,
  organizer: { name: 'Jane Doe', address: 'jane@example.com' },
  attendees: [],
  location: '',
  joinUrl: '',
  webLink: '',
  recurrence: '',
  response: 'organizer',
  categories: [],
  hasAttachments: true,
  lastModified: CHANGED,
  body: '',
};

const calendarRun = (turn: Turn, broken: Parameters<typeof createCalendarReaderFake>[0]): Promise<Result<SourceRun, StepError>> =>
  createSyncCalendar({
    ...depsOf(turn),
    reader: createCalendarReaderFake({
      changes: turn.first ? [{ id: 'a', removed: false }] : [],
      deltaLink: 'cursor',
      events: { a: EVENT },
      attachments: { a: [{ id: 'att', name: 'Venues.xlsx', contentType: '', size: 1 }] },
      ...(turn.refused ? broken : {}),
    }),
  })({ dryRun: false, concurrency: 1 });

const RECORD = { folder: 't', conversationIds: ['conv'], file: 'threads/t/note.md', messageIds: ['m1'], lastMessage: CHANGED, attachments: [], inlineImages: [] };

const LOST_FILE = [{ path: 'c.docx', reason: 'transient: Graph is busy' }];
const UNLISTED = [{ path: 'message m1', reason: 'could not list what it carried: Graph is busy' }];

// A newer thread of the group, which lands: the runs after it no longer reach the older one by its date.
const NEWER = { id: 'newer', topic: 'Newer', lastDelivered: '2026-09-09T09:00:00Z', hasAttachments: false };

// A thread that is refused whole, or that lands without one of its files.
const rendering = (turn: Turn, whole: boolean, lost = LOST_FILE): RenderThread => {
  const render: RenderThread = async (input) => {
    if (input.label === NEWER.topic)
      return ok({ kind: 'rendered', thread: { record: { ...RECORD, lastMessage: NEWER.lastDelivered }, linked: {}, attachments: {}, filesSkipped: [], filesFailed: [] } });
    if (turn.refused && whole) return err({ kind: 'transient', message: 'Graph is busy' });
    if (!turn.refused) await turn.files.writeText('kb/whole.md', 'the thread');
    return ok({
      kind: 'rendered',
      thread: {
        record: RECORD,
        linked: {},
        attachments: {},
        filesSkipped: [],
        filesFailed: turn.refused ? lost : [],
        ...(turn.refused && lost === UNLISTED ? { listBusy: true as const } : {}),
      },
    });
  };
  return render;
};

const mailRun = (turn: Turn, whole: boolean, lost = LOST_FILE): Promise<Result<SourceRun, StepError>> => {
  const message = {
    id: 'm1',
    conversationId: 'conv',
    subject: 'Budget',
    received: CHANGED,
    hasAttachments: false,
    from: { name: 'Jane Doe', address: 'jane@example.com' },
    to: [],
    isDeleted: false,
  };
  const reader = createMailReaderFake({
    folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }],
    pages: [{ messages: turn.first ? [message] : [], skipped: 0, deltaLink: 'cursor' }],
  });
  return createSyncMailbox({ ...depsOf(turn), reader, renderThread: rendering(turn, whole, lost) })({ maxBytes: MAX_BYTES, concurrency: 1, dryRun: false });
};

const groupRun = (turn: Turn, whole: boolean, lost = LOST_FILE): Promise<Result<SourceRun, StepError>> =>
  createSyncGroup({
    ...depsOf(turn),
    reader: createGroupReaderFake({ threads: { g1: [NEWER, { id: 'conv', topic: 'Budget', lastDelivered: CHANGED, hasAttachments: false }] } }),
    renderThreadFor: () => rendering(turn, whole, lost),
  })({ group: { id: 'g1', name: 'Finance', mail: 'finance@example.com' }, maxBytes: MAX_BYTES, concurrency: 1, dryRun: false });

const PLAN = { id: 'p1', title: 'Offsite', groupId: 'g1' };
const CARD = {
  id: 't1',
  title: 'Book',
  bucketId: 'b1',
  orderHint: '1',
  percentComplete: 0,
  priority: 5,
  start: '',
  due: '',
  completed: '',
  created: CHANGED,
  assigneeIds: [],
  labels: [],
  createdBy: '',
  etag: 'e1',
};
const TODO = {
  id: 't1',
  title: 'Book',
  status: 'notStarted',
  importance: 'normal',
  notes: '',
  created: CHANGED,
  lastModified: CHANGED,
  due: '',
  completed: '',
  categories: [],
  steps: [],
  links: [],
};
const JANE = { id: 'jane', name: 'Jane Doe', title: '', department: '', email: '', phones: [], office: '', enabled: true, member: true, manager: undefined };
const LIST = { id: 'l1', name: 'Issues', description: '', webUrl: '', template: 'genericList', hidden: false };

const ALL_SOURCES: ReadonlyArray<AskedSource> = [
  { name: 'a document of a library', run: (turn) => libraryRun(turn, ITEM, { failItems: { '01ABC': { kind: 'transient', message: 'timeout' } } }), landed: 'Plan.pdf.md' },
  {
    name: 'a document that landed without its pictures',
    run: (turn) =>
      libraryRun(
        turn,
        { ...ITEM, id: '01PIC', name: 'Costs.xlsx', path: 'Costs.xlsx', webUrl: 'https://tenant.sharepoint.com/Costs.xlsx' },
        { failImages: { kind: 'transient', message: 'timeout' } }
      ),
    landed: 'image-01.png',
  },
  { name: 'an event that cannot be read', run: (turn) => calendarRun(turn, { failEvents: ['a'] }), landed: 'Offsite.md' },
  { name: 'an event whose attachments cannot be listed', run: (turn) => calendarRun(turn, { failListing: ['a'] }), landed: 'Venues.xlsx.md' },
  { name: 'a mail thread', run: (turn) => mailRun(turn, true), landed: 'whole.md' },
  { name: 'a file of a mail thread', run: (turn) => mailRun(turn, false), landed: 'whole.md' },
  { name: 'a file of a mail thread whose files are not listed', run: (turn) => mailRun(turn, false, UNLISTED), landed: 'whole.md' },
  { name: 'a thread of a group inbox', run: (turn) => groupRun(turn, true), landed: 'whole.md' },
  { name: 'a file of a thread of a group inbox', run: (turn) => groupRun(turn, false), landed: 'whole.md' },
  { name: 'a file of a thread of a group inbox whose files are not listed', run: (turn) => groupRun(turn, false, UNLISTED), landed: 'whole.md' },
  {
    name: 'a post of a channel',
    landed: 'Launch.md',
    run: (turn) => {
      const post = { id: 'a', subject: 'Launch', author: 'Jane Doe', created: CHANGED, lastModified: CHANGED, deleted: false, webUrl: '', preview: '' };
      const reader = createTeamReaderFake({ posts: { c1: [post] }, postsFrom: { cursor: [] }, deltaLinks: { c1: 'cursor' }, failPosts: turn.refused ? ['a'] : [] });
      return createSyncTeam({ ...depsOf(turn), reader })({ team: { id: 'team', name: 'Leads' }, channels: [{ id: 'c1', name: 'General' }], dryRun: false, concurrency: 1 });
    },
  },
  {
    name: 'a page of a notebook',
    landed: 'Kick-off.md',
    run: (turn) => {
      const page = { id: 'a', title: 'Kick-off', created: CHANGED, lastModified: CHANGED, webUrl: '' };
      const reader = createNotebookReaderFake({ sections: { nb: [{ id: 's', name: 'Meetings', group: '' }] }, pages: { s: [page] }, failMarkdownOf: turn.refused ? ['a'] : [] });
      return createSyncNotebook({ ...depsOf(turn), reader })({
        notebook: { id: 'nb', name: 'Notes', webUrl: '', site: { id: 's1', name: 'Contoso' } },
        dryRun: false,
        concurrency: 1,
      });
    },
  },
  {
    name: 'a picture of a chat',
    landed: 'm1-1.png',
    run: (turn) => {
      const deps = depsOf(turn);
      const drive = createDriveReaderFake();
      const message = { id: 'm1', author: 'Jane Doe', sent: CHANGED, text: pictureMarker(0), files: [], pictures: 1, webUrl: '' };
      const reader = createChatReaderFake({
        chats: [{ id: 'chat', kind: 'group', topic: 'Budget', members: [], lastMessageAt: CHANGED }],
        messages: { chat: [message] },
        pictures: { m1: [{ path: 'media/image1.png', bytes: new Uint8Array([1]) }] },
        failPicturesOf: turn.refused ? ['m1'] : [],
      });
      return createSyncChats({ ...deps, reader, drive, convertFile: createConvertFile({ ...deps, reader: drive }) })({
        maxBytes: MAX_BYTES,
        all: true,
        dryRun: false,
        concurrency: 1,
      });
    },
  },
  {
    name: 'a To Do task that the disk refuses',
    landed: 'Book.md',
    run: (turn) =>
      createSyncTodo({ ...depsOf(refusingNote(turn, 'Book.md')), reader: createTodoReaderFake({ tasks: { l1: [TODO] } }) })({
        list: { id: 'l1', name: 'Tasks' },
        dryRun: false,
        concurrency: 1,
      }),
  },
  {
    name: 'a Planner task that the disk refuses',
    landed: 'Book.md',
    run: (turn) => {
      const details = { t1: { description: '', checklist: [], references: [], etag: 'd1' } };
      const reader = createPlanReaderFake({ plans: [PLAN], buckets: { p1: [{ id: 'b1', name: 'To do', orderHint: '1' }] }, tasks: { p1: [CARD] }, details });
      return createSyncPlan({ ...depsOf(refusingNote(turn, 'Book.md')), reader })({ plan: PLAN, dryRun: false, concurrency: 1 });
    },
  },
  {
    name: 'a SharePoint list that the disk refuses',
    landed: 'Issues.md',
    run: (turn) => {
      const reader = createListReaderFake({ lists: { s1: [LIST] }, columns: { l1: [{ name: 'Title', label: 'Title', hidden: false, readOnly: false }] }, rows: { l1: [] } });
      return createSyncLists({ ...depsOf(refusingNote(turn, 'Issues.md')), reader })({ site: { id: 's1', name: 'Contoso' }, dryRun: false, concurrency: 1 });
    },
  },
  {
    name: 'a page of a person that the disk refuses',
    landed: 'Jane Doe.md',
    run: (turn) => {
      const reader = createPeopleReaderFake({ members: { t1: [{ userId: 'jane', name: 'Jane Doe' }] }, profiles: { jane: JANE } });
      return createSyncPeople({ ...depsOf(refusingNote(turn, 'Jane Doe.md')), reader, teams: { listTeams: async () => ok([{ id: 't1', name: 'All' }]) } })({
        dryRun: false,
        concurrency: 1,
      });
    },
  },
];

// The sources that ask for an item one time a day.
export const ASKED_SOURCES: ReadonlyArray<AskedSource> = ALL_SOURCES.filter(({ name }) => /^(?:a document|an event|a mail|a thread|a file of)/.test(name));
