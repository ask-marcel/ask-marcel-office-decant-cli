import type { SourceKind } from '../domain/sync-state.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { StepError } from '../use-cases/ports/step-error.ts';
import { createConvertFile } from '../use-cases/convert-file.ts';
import type { RunFiles } from '../use-cases/record-rows.ts';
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
import { createTeamReaderFake } from './team-reader-fake.ts';
import { createTodoReaderFake } from './todo-reader-fake.ts';

// One source that holds one item it can never get, named `Budget`: its note is refused by the disk, or
// its thread by Microsoft 365. `lastTry` is the run that names it for the last time.
export type ProblemSourceCase = {
  readonly kind: SourceKind;
  readonly lastTry: number;
  readonly run: (files: FilesFake, record: RunFiles) => Promise<Result<SourceRun, StepError>>;
};

// A disk that takes every file but the note of the item.
export const diskWithoutBudget = (): FilesFake => createFilesFake({ failWritesMatching: 'Budget' });

const WHEN = '2026-09-08T10:00:00Z';
const shared = (
  files: FilesFake
): {
  files: FilesFake;
  clock: ReturnType<typeof createClockFake>;
  logger: ReturnType<typeof createLoggerFake>;
  progress: ReturnType<typeof createProgressFake>;
  kbRoot: string;
} => ({
  files,
  clock: createClockFake('2026-09-09T14:00:00Z'),
  logger: createLoggerFake(),
  progress: createProgressFake(),
  kbRoot: 'kb',
});
const PLAIN = { dryRun: false, concurrency: 1 } as const;
const busy: RenderThread = async () => err({ kind: 'transient', message: 'Graph is busy' });

const MAIL: MailMessage = {
  ...{ id: 'm1', conversationId: 'conv-1', subject: 'Budget', received: WHEN, hasAttachments: false, from: { name: 'Jane Doe', address: 'jane@example.com' }, to: [] },
  ...{ isDeleted: false, folderId: 'inbox', flag: 'notFlagged', importance: 'normal', categories: [] },
};

export const PROBLEM_SOURCES: ReadonlyArray<ProblemSourceCase> = [
  {
    kind: 'mailbox',
    lastTry: 3,
    // The mail comes in the first run only: a message that comes again starts the tries again.
    run: (files, record) => {
      const messages = files.written.has('kb/Mailbox/.sync-state.json') ? [] : [MAIL];
      const reader = createMailReaderFake({ folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }], pages: [{ messages, skipped: 0, deltaLink: 'cursor' }] });
      return createSyncMailbox({ ...shared(files), reader, timezone: 'UTC', renderThread: busy })({ ...PLAIN, ...record, maxBytes: 1024 });
    },
  },
  {
    kind: 'group',
    lastTry: 3,
    run: (files, record) => {
      const group = { id: 'group-1', name: 'Northwind', mail: 'northwind@example.com' };
      const reader = createGroupReaderFake({ threads: { [group.id]: [{ id: 'AAQk', topic: 'Budget', lastDelivered: WHEN, hasAttachments: false }] } });
      return createSyncGroup({ ...shared(files), reader, renderThreadFor: () => busy })({ ...PLAIN, ...record, group, maxBytes: 1024 });
    },
  },
  {
    kind: 'site',
    lastTry: 3,
    run: (files, record) => {
      const item = { id: '01A', name: 'Budget.docx', kind: 'file', size: 4096, path: 'Budget.docx', lastModified: WHEN, cTag: 'c1', webUrl: '' } as const;
      const reader = createDriveReaderFake({ pages: [{ items: [item], skipped: 0, deltaLink: 'cursor' }] });
      const deps = { ...shared(files), reader, timezone: 'UTC' };
      const site = { id: 'site-1', name: 'Northwind', webUrl: 'https://tenant.sharepoint.com/sites/X' };
      return createSyncSite({ ...deps, convertFile: createConvertFile(deps) })({ ...PLAIN, ...record, site, drives: [{ id: 'b!one', name: 'Documents' }], maxBytes: 8192 });
    },
  },
  {
    kind: 'chats',
    lastTry: 1,
    run: (files, record) => {
      const chat = { id: '19:aaa', kind: 'group', topic: 'Planning', members: ['Jane Doe'], lastMessageAt: WHEN } as const;
      const file = { name: 'Budget.xlsx', url: 'https://tenant.sharepoint.com/Budget.xlsx' };
      const message = { id: '1', author: 'Jane Doe', sent: WHEN, text: 'the plan', files: [file], pictures: 0, webUrl: '', mine: false };
      const reader = createChatReaderFake({
        chats: [chat],
        messages: { [chat.id]: [message] },
        failLinks: { [file.url]: { kind: 'permanent', message: 'accessDenied', status: 403 } },
      });
      const deps = { ...shared(files), drive: createDriveReaderFake(), timezone: 'UTC' };
      return createSyncChats({ ...deps, reader, convertFile: createConvertFile({ ...deps, reader: deps.drive }) })({ ...PLAIN, ...record, all: true, maxBytes: 1024 });
    },
  },
  {
    kind: 'team',
    lastTry: 3,
    run: (files, record) => {
      const post = { id: 'a', subject: 'Budget', author: 'Jane Doe', created: WHEN, lastModified: WHEN, deleted: false, webUrl: '', preview: '' };
      const reader = createTeamReaderFake({ posts: { general: [post] }, deltaLinks: { general: 'cursor' } });
      return createSyncTeam({ ...shared(files), reader, timezone: 'UTC' })({
        ...PLAIN,
        ...record,
        team: { id: 'team-1', name: 'Northwind' },
        channels: [{ id: 'general', name: 'General' }],
      });
    },
  },
  {
    kind: 'todo',
    lastTry: 3,
    run: (files, record) => {
      const list = { id: 'list-1', name: 'Tasks' };
      const task = {
        ...{ id: 't', title: 'Budget', status: 'notStarted', importance: 'normal', notes: '', created: WHEN, lastModified: WHEN },
        due: '',
        completed: '',
        categories: [],
        steps: [],
        links: [],
      };
      return createSyncTodo({ ...shared(files), reader: createTodoReaderFake({ tasks: { [list.id]: [task] } }) })({ ...PLAIN, ...record, list });
    },
  },
  {
    kind: 'plan',
    lastTry: 3,
    run: (files, record) => {
      const plan = { id: 'plan-1', title: 'Offsite 2026', groupId: 'group-1' };
      const task = {
        ...{ id: 't', title: 'Budget', bucketId: 'b', orderHint: '1', percentComplete: 0, priority: 5, start: '', due: '', completed: '', created: WHEN },
        ...{ assigneeIds: [], labels: [], createdBy: 'Jane Doe', etag: 'e1' },
      };
      const details = { t: { description: '', checklist: [], references: [], etag: 'd1' } };
      const reader = createPlanReaderFake({ plans: [plan], buckets: { [plan.id]: [{ id: 'b', name: 'To do', orderHint: '1' }] }, tasks: { [plan.id]: [task] }, details });
      return createSyncPlan({ ...shared(files), reader })({ ...PLAIN, ...record, plan });
    },
  },
  {
    kind: 'notebook',
    lastTry: 3,
    run: (files, record) => {
      const notebook = { id: 'nb', name: 'Northwind Notebook', webUrl: '', site: { id: 'site-1', name: 'Northwind' } };
      const page = { id: 'p', title: 'Budget', created: WHEN, lastModified: WHEN, webUrl: '' };
      const reader = createNotebookReaderFake({ sections: { nb: [{ id: 's', name: 'Meetings', group: '' }] }, pages: { s: [page] } });
      return createSyncNotebook({ ...shared(files), reader })({ ...PLAIN, ...record, notebook });
    },
  },
  {
    kind: 'lists',
    lastTry: 3,
    run: (files, record) => {
      const list = { id: 'l', name: 'Budget', description: '', webUrl: '', template: 'genericList', hidden: false };
      const columns = { l: [{ name: 'Title', label: 'Title', hidden: false, readOnly: false }] };
      const reader = createListReaderFake({ lists: { 'site-1': [list] }, columns, rows: { l: [{ id: '1', lastModified: WHEN, webUrl: '', fields: { Title: 'Falcon' } }] } });
      return createSyncLists({ ...shared(files), reader })({ ...PLAIN, ...record, site: { id: 'site-1', name: 'Northwind' } });
    },
  },
  {
    kind: 'people',
    lastTry: 3,
    run: (files, record) => {
      const person = {
        ...{ id: 'b', name: 'Budget Office', title: '', department: '', email: 'b@example.com', phones: [], office: '', enabled: true, member: true },
        manager: undefined,
      };
      const reader = createPeopleReaderFake({ members: { t: [{ userId: 'b', name: person.name }] }, profiles: { b: person } });
      return createSyncPeople({ ...shared(files), reader, teams: { listTeams: async () => ok([{ id: 't', name: 'Northwind' }]) } })({ ...PLAIN, ...record });
    },
  },
  {
    kind: 'calendar',
    lastTry: 3,
    run: (files, record) => {
      const event = {
        ...{
          id: 'Budget-1',
          subject: 'Budget',
          kind: 'singleInstance',
          start: WHEN,
          end: WHEN,
          allDay: false,
          cancelled: false,
          organizer: { name: 'Jane Doe', address: 'jane@example.com' },
        },
        ...{ attendees: [], location: '', joinUrl: '', webLink: '', recurrence: '', response: 'none', categories: [], hasAttachments: false, lastModified: WHEN, body: '' },
      } as const;
      const reader = createCalendarReaderFake({ changes: [{ id: 'Budget-1', removed: false }], deltaLink: 'cursor', events: { 'Budget-1': event } });
      return createSyncCalendar({ ...shared(files), reader, timezone: 'UTC' })({ ...PLAIN, ...record });
    },
  },
];
