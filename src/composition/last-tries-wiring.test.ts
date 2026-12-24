import { describe, expect, it } from 'bun:test';
import { pictureMarker } from '../domain/chat-message.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import { err, ok } from '../domain/result.ts';
import type { MarcelCommand } from '../infra/drive-reader-marcel.ts';
import { STATE_VERSION, THREAD_FORM } from '../domain/mail-state.ts';
import { NOT_CONVERTED } from '../domain/retry-policy.ts';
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
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import { buildDeps } from './build-deps.ts';
import type { DepOverrides } from './build-deps.ts';
import { readConfig } from './config.ts';

const LONG_BEFORE = '2026-01-01';
const CHANGED = '2025-12-30T09:00:00Z';
const TEAM_ROOT = 'kb/Teams/Leads';

const documentOf = (id: string): object => ({
  attempts: 3,
  reason: 'transient: timeout',
  asked: LONG_BEFORE,
  item: { id, name: `${id}.pdf`, kind: 'file', size: 10, path: `${id}.pdf`, lastModified: CHANGED, cTag: 'c', webUrl: '' },
});

const SITE = {
  version: 1,
  source: { kind: 'site', id: 's1', name: 'Contoso', webUrl: 'https://x' },
  lastRun: '',
  drives: { d1: { name: 'Documents', deltaLink: 'cursor', items: {}, retry: { a: documentOf('a'), b: documentOf('b'), c: documentOf('c'), d: documentOf('d') } } },
};
const TEAM = {
  version: 1,
  source: { kind: 'team', id: 'team', name: 'Leads' },
  lastRun: '',
  channels: { c1: { name: 'General', posts: {} } },
  retry: { p1: { attempts: 3, version: CHANGED, name: 'General/Launch', reason: 'busy', asked: LONG_BEFORE, place: 'c1' } },
};
const CALENDAR = {
  version: 1,
  source: { kind: 'calendar', id: 'calendar', name: 'Calendar' },
  lastRun: '',
  events: {},
  deltaLink: 'cursor',
  retry: Object.fromEntries(['a', 'b', 'c', 'd'].map((id) => [id, { attempts: 3, version: 'unread', name: id, reason: 'busy', asked: LONG_BEFORE }])),
};

const parts = (texts: Readonly<Record<string, object>>, directories: Readonly<Record<string, ReadonlyArray<string>>>): DepOverrides => ({
  files: createFilesFake({ directories, texts: Object.fromEntries(Object.entries(texts).map(([path, state]) => [path, JSON.stringify(state)])) }),
  logger: createLoggerFake(),
  mail: createMailReaderFake(),
  group: createGroupReaderFake(),
  todo: createTodoReaderFake(),
  people: createPeopleReaderFake(),
  chat: createChatReaderFake(),
  notebook: createNotebookReaderFake(),
  list: createListReaderFake(),
  plan: createPlanReaderFake(),
  prompt: createPromptFake(),
  clock: createClockFake(),
});

const CONFIG = readConfig({ env: {}, interactive: false, timezone: '', machineTimezone: 'UTC' });
const UPDATE = { command: 'update' as const, driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false };

describe('the wired run, when Microsoft is busy', () => {
  it('asks for three items out of tries without a wait, and leaves the rest', async () => {
    const waits: number[] = [];
    const asked: string[] = [];
    const answered = (value: unknown): MarcelCommand => ({ execute: async () => ok(value) });
    const deps = buildDeps(CONFIG, {
      ...parts({ 'kb/Calendar/.sync-state.json': CALENDAR }, { kb: ['Calendar'] }),
      reader: createDriveReaderFake(),
      team: createTeamReaderFake(),
      api: {
        graph: {},
        fs: {},
        sleep: async (ms) => {
          waits.push(ms);
        },
        commands: {
          'next-page': answered({ value: [] }),
          'list-calendar-view': answered({ value: [] }),
          'get-calendar-event': {
            execute: async (_graph, params) => {
              asked.push(params['eventId'] ?? '');
              return err({ type: 'api_error', status: 429, message: 'TooManyRequests' });
            },
          },
        },
      },
    });

    await deps.runSync(UPDATE);

    expect(asked).toEqual(['a', 'b', 'c']);
    expect(waits).toStrictEqual([]);
  });

  it('counts the refusals of each source by itself: a busy site does not keep a team from its post', async () => {
    const team = createTeamReaderFake({ postsFrom: { cursor: [] } });
    const converted: string[] = [];
    const fake = createDriveReaderFake({ pages: [{ items: [], skipped: 0, deltaLink: 'cursor' }] });
    const reader: typeof fake = {
      ...fake,
      markdown: async (ref) => {
        converted.push(ref.itemId);
        return err({ kind: 'transient', message: 'timeout' });
      },
    };
    const deps = buildDeps(CONFIG, {
      ...parts(
        {
          'kb/SharePoint sites/Contoso/.sync-state.json': SITE,
          [`${TEAM_ROOT}/.sync-state.json`]: { ...TEAM, channels: { c1: { name: 'General', deltaLink: 'cursor', replies: true, posts: {} } } },
        },
        { kb: ['SharePoint sites', 'Teams'], 'kb/SharePoint sites': ['Contoso'], 'kb/Teams': ['Leads'] }
      ),
      reader,
      team,
      calendar: createCalendarReaderFake(),
    });

    await deps.runSync(UPDATE);

    expect(converted).toEqual(['a', 'b', 'c']);
    expect(team.calls).toEqual(['postsDelta:c1:cursor', 'postsDelta:c1:fresh']);
  });
});

const siteState = (name: string, retry: Readonly<Record<string, object>>): object => ({
  ...SITE,
  source: { kind: 'site', id: name, name, webUrl: `https://${name}` },
  drives: { [name]: { name: 'Documents', deltaLink: 'cursor', items: {}, retry } },
});

// Two sites and the ledger of each. Only `good` comes; every other document fails with `message`.
const twoSites = async (first: Readonly<Record<string, object>>, message: string, days: number): Promise<ReadonlyArray<string>> => {
  const asked: string[] = [];
  const states = {
    'kb/SharePoint sites/Alpha/.sync-state.json': siteState('Alpha', first),
    'kb/SharePoint sites/Beta/.sync-state.json': siteState('Beta', { good: documentOf('good') }),
  };
  const shared = parts(states, { kb: ['SharePoint sites'], 'kb/SharePoint sites': ['Alpha', 'Beta'] });
  for (let day = 1; day <= days; day += 1) {
    const fake = createDriveReaderFake({ pages: [{ items: [], skipped: 0, deltaLink: 'cursor' }] });
    const reader: typeof fake = {
      ...fake,
      deltaFrom: async () => ok({ items: [], skipped: 0, deltaLink: 'cursor' }),
      markdown: async (ref) => {
        asked.push(ref.itemId);
        return ref.itemId === 'good' ? ok('the words') : err({ kind: 'transient', message });
      },
    };
    const clock = createClockFake(`2026-09-0${day}T08:00:00Z`);
    await buildDeps(CONFIG, { ...shared, clock, reader, team: createTeamReaderFake(), calendar: createCalendarReaderFake() }).runSync(UPDATE);
  }
  return asked;
};

describe('the wired run, when documents of one site fail every day', () => {
  it('still asks for the document of the next site, which lands', async () => {
    expect(await twoSites({ a: documentOf('a'), b: documentOf('b'), c: documentOf('c') }, 'timeout', 2)).toEqual(['a', 'b', 'c', 'good', 'a', 'b', 'c']);
  });

  it('asks for each damaged document of a site, since none of them says that Microsoft is busy', async () => {
    const damaged = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((id) => [id, documentOf(id)]));

    expect(await twoSites(damaged, `${NOT_CONVERTED}docx conversion failed: no zip`, 1)).toEqual(['a', 'b', 'c', 'd', 'e', 'good']);
  });

  it('asks again for a document that version 0.3.0 gave up, whose entry holds no day', async () => {
    const older = Object.fromEntries(Object.entries(documentOf('old')).filter(([key]) => key !== 'asked'));

    expect(await twoSites({ old: { ...older, reason: 'write-failed: disk full' } }, 'timeout', 1)).toEqual(['old', 'good']);
  });
});

const IDS = ['a', 'b', 'c', 'd'];
const givenUpAs = (entry: object): object => Object.fromEntries(IDS.map((id) => [id, { attempts: 3, reason: 'transient: timeout', asked: LONG_BEFORE, ...entry }]));
const versioned = (name: string): object => ({ attempts: 3, version: CHANGED, name, reason: 'the pictures could not be read: transient: timeout', asked: LONG_BEFORE });
const stateOf = (source: object, rest: object): object => ({ version: 1, source, lastRun: '', ...rest });

type Wired = { readonly folder: string; readonly state: object; readonly overrides: DepOverrides; readonly calls: () => ReadonlyArray<string> };

// Each source that asks once a day, with four items out of tries, and a Microsoft that is busy for them all.
const WIRED: Readonly<Record<string, () => Wired>> = {
  'the mailbox': () => {
    const mail = createMailReaderFake({ failCalls: { conversation: { kind: 'transient', message: 'timeout' } } });
    const conversations = Object.fromEntries(IDS.map((id) => [id, { threadId: id, root: id }]));
    const state = stateOf(
      { kind: 'mailbox', id: 'mailbox', name: 'Mailbox' },
      { version: STATE_VERSION, folders: {}, threads: {}, conversations, linked: {}, attachments: {}, pending: [], retry: givenUpAs({}) }
    );
    return { folder: 'Mailbox', state, overrides: { mail }, calls: () => mail.calls.filter((call) => call.startsWith('conversation:')) };
  },
  'a group inbox': () => {
    const asked: string[] = [];
    // The newest thread is on the disk: the others are asked for by their entries, not by their dates.
    const newest = '2025-12-31T09:00:00Z';
    const filed = {
      folder: 't',
      conversationIds: ['newest'],
      file: 'threads/t/note.md',
      messageIds: ['m1'],
      lastMessage: newest,
      attachments: [],
      inlineImages: [],
      form: THREAD_FORM,
    };
    const threads = {
      g1: [{ id: 'newest', topic: 'Budget', lastDelivered: newest, hasAttachments: false }, ...IDS.map((id) => ({ id, topic: id, lastDelivered: CHANGED, hasAttachments: false }))],
    };
    const group: ReturnType<typeof createGroupReaderFake> = {
      ...createGroupReaderFake({ groups: [{ id: 'g1', name: 'Finance', mail: 'finance@example.com' }], threads }),
      conversation: async (id) => {
        asked.push(id);
        return err({ kind: 'transient', message: 'timeout' });
      },
    };
    const state = stateOf({ kind: 'group', id: 'g1', name: 'Finance' }, { threads: { newest: filed }, linked: {}, attachments: {}, retry: givenUpAs({}) });
    return { folder: 'Group inboxes/Finance', state, overrides: { group }, calls: () => asked };
  },
  'the calendar': () => {
    const asked: string[] = [];
    const calendar: ReturnType<typeof createCalendarReaderFake> = {
      ...createCalendarReaderFake({ deltaLink: 'cursor' }),
      event: async (id) => {
        asked.push(id);
        return err({ kind: 'transient', message: 'timeout' });
      },
    };
    return { folder: 'Calendar', state: CALENDAR, overrides: { calendar }, calls: () => asked };
  },
  'a team': () => {
    const asked: string[] = [];
    const channels = Object.fromEntries(IDS.map((id) => [id, { name: id, deltaLink: 'cursor', replies: true, posts: {} }]));
    const retry = Object.fromEntries(IDS.map((id) => [`post ${id}`, { ...versioned(id), place: id }]));
    const team: ReturnType<typeof createTeamReaderFake> = {
      ...createTeamReaderFake(),
      postsDelta: async (_team, channel, cursor) => {
        if (cursor !== undefined) return ok({ posts: [], deltaLink: cursor });
        asked.push(channel);
        return err({ kind: 'transient', message: 'timeout' });
      },
    };
    return { folder: 'Teams/Leads', state: { ...TEAM, channels, retry }, overrides: { team }, calls: () => asked };
  },
  'a notebook': () => {
    const asked: string[] = [];
    const pages = { s: IDS.map((id) => ({ id, title: id, created: CHANGED, lastModified: CHANGED, webUrl: '' })) };
    const notebook: ReturnType<typeof createNotebookReaderFake> = {
      ...createNotebookReaderFake({ sections: { nb: [{ id: 's', name: 'Meetings', group: '' }] }, pages }),
      pageMarkdown: async (_notebook, id) => {
        asked.push(id);
        return err({ kind: 'transient', message: 'timeout' });
      },
    };
    const source = { kind: 'notebook', id: 'nb', name: 'Notes', webUrl: '', site: { id: 's1', name: 'Contoso' } };
    const retry = Object.fromEntries(IDS.map((id) => [id, versioned(id)]));
    return { folder: 'OneNote/Notes', state: stateOf(source, { pages: {}, retry }), overrides: { notebook }, calls: () => asked };
  },
  'a plan': () => {
    const card = { bucketId: '', orderHint: '', percentComplete: 0, priority: 5, start: '', due: '', completed: '', created: CHANGED, assigneeIds: [], labels: [], createdBy: '' };
    const plan = createPlanReaderFake({
      plans: [{ id: 'p1', title: 'Offsite', groupId: 'g1' }],
      tasks: { p1: IDS.map((id) => ({ ...card, id, title: id, etag: id })) },
      failDetailsOf: IDS,
    });
    const retry = Object.fromEntries(IDS.map((id) => [id, { ...versioned(id), version: 'unread' }]));
    const state = stateOf({ kind: 'plan', id: 'p1', name: 'Offsite' }, { plan: { id: 'p1', title: 'Offsite', groupId: 'g1' }, tasks: {}, retry });
    return { folder: 'Planner/Offsite', state, overrides: { plan }, calls: () => plan.calls.filter((call) => call.startsWith('details:')) };
  },
  'the chats': () => {
    const asked: string[] = [];
    const messageOf = (id: string): ChatMessage => ({ id, author: 'Jane Doe', sent: CHANGED, text: pictureMarker(0), files: [], pictures: 1, webUrl: '' });
    const fake = createChatReaderFake({
      chats: IDS.map((id) => ({ id, kind: 'group', topic: id, members: [], lastMessageAt: CHANGED })),
      messages: Object.fromEntries(IDS.map((id) => [id, [messageOf(id)]])),
      pictures: Object.fromEntries(IDS.map((id) => [id, [{ path: 'media/image1.png', bytes: new Uint8Array([1]) }]])),
      failPicturesOf: IDS,
    });
    const chat: typeof fake = {
      ...fake,
      messages: async (id, ...rest) => {
        asked.push(id);
        return fake.messages(id, ...rest);
      },
    };
    const retry = Object.fromEntries(IDS.map((id) => [id, versioned(id)]));
    return { folder: 'Chats', state: stateOf({ kind: 'chats', id: 'chats', name: 'Chats' }, { follow: 'all', chats: {}, retry }), overrides: { chat }, calls: () => asked };
  },
};

describe('the wired run, a second time in the same program', () => {
  for (const [name, wire] of Object.entries(WIRED)) {
    it(`counts the busy answers from zero for ${name}`, async () => {
      const { folder, state, overrides, calls } = wire();
      const [top = '', inside] = folder.split('/');
      const directories = { kb: [top], ...(inside === undefined ? {} : { [`kb/${top}`]: [inside] }) };
      const deps = buildDeps(CONFIG, {
        ...parts({ [`kb/${folder}/.sync-state.json`]: state }, directories),
        reader: createDriveReaderFake(),
        team: createTeamReaderFake(),
        calendar: createCalendarReaderFake(),
        ...overrides,
      });

      await deps.runSync(UPDATE);
      const first = calls().length;
      await deps.runSync(UPDATE);

      expect([first, calls().length]).toEqual([3, 4]);
    });
  }
});
