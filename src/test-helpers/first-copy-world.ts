import { expect } from 'bun:test';
import { CHOSEN_FILE } from '../domain/chosen-sources.ts';
import type { ChannelPost } from '../domain/channel-post.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import type { Plan } from '../domain/planner.ts';
import { refusedSource } from '../domain/site-list-part.ts';
import type { SitesLeftOut } from '../domain/site-list-part.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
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
import { createPromptFake } from './prompt-fake.ts';
import { createTeamReaderFake } from './team-reader-fake.ts';
import type { DriveReaderError } from '../use-cases/ports/drive-reader.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import type { SourceRun } from '../use-cases/sync-site.ts';
import { buildDeps } from '../composition/build-deps.ts';
import { readConfig } from '../composition/config.ts';
import { exitCodeOf } from '../composition/exit-code.ts';

// A first copy that Microsoft refuses in part, and the updates after it. The whole wiring runs here,
// since what one run keeps for the next one is the point.
export const CHOSEN = `kb/${CHOSEN_FILE}`;
export const BUSY: DriveReaderError = { kind: 'throttled', message: 'HTTP 429' };
export const DENIED: DriveReaderError = { kind: 'permanent', status: 403, message: 'HTTP 403' };
export const SIGNED_OUT: DriveReaderError = { kind: 'auth', message: 'sign in again' };

export const SITE = { id: 'site-1', name: 'Projects', webUrl: 'https://tenant.example/sites/projects' };
export const OTHER = { id: 'site-2', name: 'Archive', webUrl: 'https://tenant.example/sites/archive' };
export const DOCS = { id: 'drive-1', name: 'Documents' };
export const PLANS = { id: 'drive-2', name: 'Drawings' };
export const SALES = { id: 'team-1', name: 'Sales' };
export const GENERAL = { id: 'channel-1', name: 'General' };
export const DEALS = { id: 'channel-2', name: 'Deals' };
const NORTH = { id: 'group-1', name: 'North', mail: 'north@example.com' };
const SOUTH = { id: 'group-2', name: 'South', mail: 'south@example.com' };
const OFFSITE: Plan = { id: 'plan-1', title: 'Offsite', groupId: NORTH.id };
const BUDGET: Plan = { id: 'plan-2', title: 'Budget', groupId: SOUTH.id };
const NOTES = { id: 'notebook-1', name: 'Notes', webUrl: 'https://tenant.example/notes', site: SITE };
const DIARY = { id: 'notebook-2', name: 'Diary', webUrl: 'https://tenant.example/diary', site: OTHER };
const TASKS = { id: 'list-1', name: 'Tasks' };

const SHARED_PART = refusedSource('/me/drive/sharedWithMe') ?? { id: '', name: '' };

const document = (driveId: string): DriveItem => ({
  id: `item-${driveId}`,
  name: 'Note.docx',
  kind: 'file',
  size: 10,
  path: 'Note.docx',
  lastModified: '2026-09-08T16:20:11Z',
  cTag: 'c1',
  webUrl: 'https://tenant.example/note',
});

const post = (channelId: string): ChannelPost => ({
  id: `post-${channelId}`,
  subject: `First of ${channelId}`,
  author: 'Alex Martin',
  created: '2026-09-08T16:20:11Z',
  lastModified: '2026-09-08T16:20:11Z',
  deleted: false,
  webUrl: 'https://tenant.example/post',
  preview: 'text',
});

// Several whole runs in one test, on a busy machine.
export const SLOW = 30_000;

// What Microsoft refuses, by the thing it refuses: a drive, a channel, a list. Taken away and put
// back between the runs of one test.
export type World = {
  readonly files: FilesFake;
  readonly refused: Map<string, DriveReaderError>;
  readonly drives: Map<string, ReadonlyArray<{ readonly id: string; readonly name: string }>>;
  readonly asked: Array<string>;
  day: string;
  // How the list of what was shared answers: the only list that names the second site.
  short: DriveReaderError | undefined;
  // How many sites the search named that Microsoft then did not find.
  unfound: number;
  // What Microsoft refused and no later run asks for.
  leftOut: SitesLeftOut | undefined;
};

// The folders are those the files are in, so the store of one run is the store of the next.
export const liveFiles = (over: Partial<FilesFake> = {}): FilesFake => {
  const fake = createFilesFake();
  const under = (folder: string): ReadonlyArray<string> => [
    ...new Set(
      [...fake.written.keys()]
        .filter((path) => path.startsWith(`${folder}/`))
        .map((path) => path.slice(folder.length + 1).split('/'))
        .filter((parts) => parts.length > 1)
        .map((parts) => parts[0] ?? '')
    ),
  ];
  return { ...fake, listDirectoryNames: async (path) => ok(under(path)), ...over };
};

export const worldOf = (files: FilesFake = liveFiles()): World => ({
  files,
  refused: new Map(),
  drives: new Map([
    [SITE.id, [DOCS, PLANS]],
    [OTHER.id, [{ id: 'drive-3', name: 'Old' }]],
  ]),
  asked: [],
  day: '2026-10-12',
  short: undefined,
  unfound: 0,
  leftOut: undefined,
});

export type Ran = { readonly exit: number; readonly runs: ReadonlyArray<SourceRun>; readonly shown: ReadonlyArray<string>; readonly message: string | undefined };

const RUN: RunSyncInput = { command: 'sync', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false, since: 'all' };

export const run = async (world: World, input: Partial<RunSyncInput>, answers: ReadonlyArray<string> = [], screen: string[] = []): Promise<Ran> => {
  const fake = createPromptFake(answers);
  // `screen` has the texts of a run that stops, too.
  const prompt = {
    ...fake,
    show: (text: string): void => {
      screen.push(text);
      fake.show(text);
    },
  };
  const answer = <T>(key: string, value: T): Result<T, DriveReaderError> => {
    world.asked.push(key);
    const refused = world.refused.get(key);
    return refused === undefined ? ok(value) : err(refused);
  };
  const drive = createDriveReaderFake({ sites: [SITE, OTHER] });
  const team = createTeamReaderFake();
  const plan = createPlanReaderFake({ groupPlans: { [NORTH.id]: [OFFSITE], [SOUTH.id]: [BUDGET] } });
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files: world.files,
    // Two test runs at the same time would else share one folder of the real disk.
    runFolders: {
      appendText: async (path, text) => {
        world.files.written.set(path, `${world.files.written.get(path) ?? ''}${text}`);
        return ok(undefined);
      },
      removeFolder: async (folder) => {
        for (const path of [...world.files.written.keys()].filter((one) => one.startsWith(`${folder}/`))) world.files.written.delete(path);
        return ok(undefined);
      },
    },
    prompt,
    logger: createLoggerFake(),
    reader: {
      ...drive,
      listSites: async (refused, notFound, leftOut) => {
        world.asked.push('sites');
        if (world.short !== undefined) refused?.(SHARED_PART, world.short);
        if (world.unfound > 0) notFound?.(world.unfound);
        if (world.leftOut !== undefined) leftOut?.(world.leftOut);
        return ok(world.short === undefined ? [SITE, OTHER] : [SITE]);
      },
      siteByUrl: async (url) => answer(url, url === SITE.webUrl ? SITE : OTHER),
      listDrives: async (siteId) => answer(`drives of ${siteId}`, world.drives.get(siteId) ?? []),
      rootItemId: async (driveId) => answer(`root of ${driveId}`, 'root'),
      delta: async (ref) => answer(ref.driveId, { items: [document(ref.driveId)], skipped: 0, deltaLink: `delta-${ref.driveId}` }),
      deltaFrom: async (cursor) => answer(cursor, { items: [], skipped: 0, deltaLink: cursor }),
    },
    mail: { ...createMailReaderFake(), listFolders: async () => answer('mail', []) },
    group: {
      ...createGroupReaderFake(),
      listGroups: async () => answer('groups', [NORTH, SOUTH]),
      threads: async (groupId) => answer(`threads of ${groupId}`, []),
    },
    todo: {
      taskLists: async () => answer('to do', [TASKS]),
      tasks: async (id) => answer(`tasks of ${id}`, []),
    },
    team: {
      ...team,
      listTeams: async () => answer('teams', [SALES]),
      listChannels: async (teamId) => answer(`channels of ${teamId}`, [GENERAL, DEALS]),
      postsDelta: async (_teamId, channelId) => answer(channelId, { posts: [post(channelId)], deltaLink: `delta-${channelId}` }),
    },
    people: createPeopleReaderFake(),
    calendar: { ...createCalendarReaderFake(), eventsDelta: async () => answer('calendar', { changes: [], deltaLink: 'calendar-1' }) },
    chat: { ...createChatReaderFake(), listChats: async () => answer('chats', []) },
    notebook: {
      ...createNotebookReaderFake(),
      listNotebooks: async (sites, refusedOne) => {
        const found = [NOTES, DIARY].filter(({ site }) => {
          const theirs = answer(`notebooks of ${site.id}`, site);
          if (!theirs.ok) refusedOne?.(site, theirs.error);
          return theirs.ok && sites.some(({ id }) => id === site.id);
        });
        return ok(found);
      },
      sections: async (notebook) => answer(`sections of ${notebook.id}`, []),
    },
    list: { ...createListReaderFake(), lists: async () => answer('lists', []) },
    plan: {
      ...plan,
      listPlans: async (groups, refusedOne) => {
        const mine = answer('plans', []);
        if (!mine.ok) return mine;
        const found = groups.map((group) => {
          const theirs = answer(
            `plans of ${group.id}`,
            [OFFSITE, BUDGET].filter((one) => one.groupId === group.id)
          );
          if (!theirs.ok) refusedOne?.(group, theirs.error);
          return theirs.ok ? theirs.value : [];
        });
        return ok(found.flat());
      },
      plan: async (planId) => {
        const mine = answer(`plan ${planId}`, undefined);
        return mine.ok ? plan.plan(planId) : mine;
      },
      tasks: async (planId) => answer(`tasks of ${planId}`, []),
    },
    clock: createClockFake(`${world.day}T08:00:00Z`),
  });
  const done = await deps.runSync({ ...RUN, ...input });
  return { exit: exitCodeOf(done), runs: done.ok ? done.value : (done.error.ran ?? []), shown: prompt.shown, message: done.ok ? undefined : done.error.message };
};

export const update = async (world: World, input: Partial<RunSyncInput> = {}): Promise<Ran> => run(world, { command: 'update', since: undefined, ...input });

export const NOT_COMPLETE = 'the first copy is not complete:';
export const missing = (ran: Ran): string | undefined => ran.shown.find((line) => line.startsWith(NOT_COMPLETE));
export const chosen = (world: World): { readonly sources: ReadonlyArray<{ readonly id: string }>; readonly asked: ReadonlyArray<unknown> } =>
  JSON.parse(world.files.written.get(CHOSEN) ?? '{"sources":[],"asked":[]}');
export const nothingLeft = (world: World): void => {
  expect(chosen(world)).toMatchObject({ sources: [], asked: [] });
};
export const pathsUnder = (world: World, folder: string): ReadonlyArray<string> =>
  [...world.files.written.keys()].filter((path) => path.includes(folder) && path.endsWith('.md') && !path.endsWith('/_index.md'));
export const reasons = (ran: Ran, list: 'failed' | 'skipped'): ReadonlyArray<string> => ran.runs.flatMap((one) => one.notes[list].map((note) => `${note.path}: ${note.reason}`));

type Row = { readonly source_kind: string; readonly source: string; readonly list: string; readonly place: string | null; readonly item: string; readonly message: string };

export const rowsOf = (world: World): ReadonlyArray<Row> => {
  const path = [...world.files.written.keys()].filter((one) => one.endsWith('/problems.jsonl')).at(-1);
  const lines = path === undefined ? [] : (world.files.written.get(path) ?? '').split('\n').filter((line) => line.length > 0);
  return lines.map((line) => JSON.parse(line) as Row);
};
