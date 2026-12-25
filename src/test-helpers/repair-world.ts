// The wired program over one source of each kind with a file, and a copy of version 0.3.0 of it.
import type { CalendarEvent } from '../domain/calendar-event.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import { createCalendarReaderFake } from './calendar-reader-fake.ts';
import type { CalendarReaderSeed } from './calendar-reader-fake.ts';
import { createChatReaderFake } from './chat-reader-fake.ts';
import type { ChatReaderSeed } from './chat-reader-fake.ts';
import { createClockFake } from './clock-fake.ts';
import { createDriveReaderFake } from './drive-reader-fake.ts';
import type { DriveReaderSeed } from './drive-reader-fake.ts';
import { createFilesFake } from './files-fake.ts';
import { changeState } from './change-state.ts';
import type { FilesFake } from './files-fake.ts';
import { createGroupReaderFake } from './group-reader-fake.ts';
import { createListReaderFake } from './list-reader-fake.ts';
import { createLoggerFake } from './logger-fake.ts';
import { createMailReaderFake } from './mail-reader-fake.ts';
import type { MailReaderSeed } from './mail-reader-fake.ts';
import { createNotebookReaderFake } from './notebook-reader-fake.ts';
import { createPeopleReaderFake } from './people-reader-fake.ts';
import { createPlanReaderFake } from './plan-reader-fake.ts';
import { createPruneDiskFake } from './prune-disk-fake.ts';
import { createProgressFake } from './progress-fake.ts';
import { createPromptFake } from './prompt-fake.ts';
import { createTeamReaderFake } from './team-reader-fake.ts';
import { createTodoReaderFake } from './todo-reader-fake.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { NotebookReader } from '../use-cases/ports/notebook-reader.ts';
import type { Clock } from '../use-cases/ports/clock.ts';
import type { Files, FilesError } from '../use-cases/ports/files.ts';
import { PRUNE_KINDS } from '../domain/prune-settings.ts';
import type { PruneRequest } from '../use-cases/run-prune.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import type { UpdateInput } from '../use-cases/update-when-stale.ts';
import { buildDeps } from '../composition/build-deps.ts';
import { readConfig } from '../composition/config.ts';

const RUN: RunSyncInput = { command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false };
const QUOTED = '[Quoted reply chain removed — pass --keep-quoted true to include it]';
export const SHARED = 'https://contoso.sharepoint.com/sites/papers/Notes.msg';

export const message: MailMessage = {
  id: 'm1',
  conversationId: 'c1',
  subject: 'Offsite',
  received: '2026-09-08T09:00:00Z',
  hasAttachments: true,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
};
export const MEETING: CalendarEvent = {
  id: 'e1',
  subject: 'Offsite',
  kind: 'singleInstance',
  start: '2026-09-12T07:00:00Z',
  end: '2026-09-12T08:00:00Z',
  allDay: false,
  cancelled: false,
  organizer: undefined,
  attendees: [],
  location: '',
  joinUrl: '',
  webLink: '',
  recurrence: '',
  response: 'accepted',
  categories: [],
  hasAttachments: true,
  lastModified: '2026-09-01T07:00:00Z',
  body: '',
};
const file = (
  id: string,
  name: string,
  kind: 'file' | 'item' = 'file'
): { id: string; name: string; kind: 'file' | 'item'; contentType: string; size: number; isInline: boolean } => ({
  id,
  name,
  kind,
  contentType: '',
  size: 10,
  isInline: false,
});
const link = { url: SHARED, driveId: 'd1', itemId: 'i1', name: 'Notes.msg' };
const item: DriveItem = { id: 'i1', name: 'Notes.msg', kind: 'file', size: 10, path: 'Notes.msg', lastModified: message.received, cTag: 'v1', webUrl: SHARED };

const SITE = { id: 's1', name: 'Papers', webUrl: 'https://contoso.sharepoint.com/sites/papers' };

export type World = {
  readonly text: string;
  readonly mail?: MailReaderSeed;
  readonly drive?: DriveReaderSeed;
  readonly calendar?: CalendarReaderSeed;
  readonly notebook?: NotebookReader;
  readonly now?: string;
  // One that moves, for a run that works past midnight.
  readonly clock?: Clock;
  readonly chat?: ChatReaderSeed;
  readonly isFull?: boolean;
  // What a prune cannot delete, since another program holds it open.
  readonly busy?: ReadonlyArray<string>;
  // When the last post of the group came.
  readonly delivered?: string;
  // One on which each save of a record is slow, so that the next one waits.
  readonly saveClock?: () => number;
};

const FULL: Result<never, FilesError> = { ok: false, error: { kind: 'write-failed', path: '', message: 'the disk is full' } };

export const copiesOf = (files: FilesFake): ReadonlyArray<string> => [...files.written].filter(([path]) => path.includes('/_archive/')).map(([, text]) => text);

export const archiveDays = (files: FilesFake): ReadonlyArray<string> => [...new Set([...files.written.keys()].flatMap((path) => /^kb\/_archive\/([^/]+)\//.exec(path)?.[1] ?? []))];

type Built = Pick<ReturnType<typeof buildDeps>, 'runSync' | 'runPrune'> & { readonly shown: ReadonlyArray<string> };

const programOver = (
  files: FilesFake,
  over: Partial<UpdateInput>,
  {
    text,
    mail = {},
    drive = {},
    calendar,
    chat: chats = {},
    now = '2026-09-10T10:00:00Z',
    clock = createClockFake(now),
    isFull = false,
    busy = [],
    delivered = message.received,
    ...pace
  }: World
): Built => {
  const prompt = createPromptFake([]);
  // The disk refuses the state and the list of problems once a copy is there, so the source stops with nothing recorded.
  const write: Files['writeText'] = async (path, content) => {
    const isRefused = isFull && /(?:sync-state\.json|jsonl)$/.test(path) && copiesOf(files).length > 0;
    return isRefused ? FULL : files.writeText(path, content);
  };
  const seed: MailReaderSeed = {
    conversations: { c1: [message], 'g1|c1': [message] },
    bodies: { m1: `See ${SHARED}` },
    attachments: { m1: [file('a1', 'Seats.csv'), file('a2', 'Talk.msg'), file('a3', 'Old talk', 'item'), file('a4', 'Saved.eml')] },
    attachmentTexts: { a1: text, a2: text, a3: text },
    attachmentRaw: { a4: 'Subject: Talk\r\n\r\nYes.\n\n> Shall we meet?' },
    links: { m1: [link] },
    ...mail,
  };
  const pages = over.mailbox === true ? [{ messages: [message], skipped: 0, deltaLink: 'cursor' }] : [];
  const mailbox = createMailReaderFake({ folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }], pages, ...seed });
  const group = createGroupReaderFake({
    groups: [{ id: 'g1', name: 'Leads', mail: 'leads@example.com' }],
    threads: { g1: [{ id: 'c1', topic: 'Offsite', lastDelivered: delivered, hasAttachments: true }] },
    ...seed,
  });
  const library = createDriveReaderFake({
    sites: [SITE],
    drives: [{ id: 'd1', name: 'Docs' }],
    pages: [{ items: [item], deltaLink: 'c1', skipped: 0 }],
    items: { i1: item },
    markdown: { i1: text },
    ...drive,
  });
  const chat = createChatReaderFake({
    chats: [{ id: 'ch1', kind: 'group', topic: 'Offsite', members: [], lastMessageAt: message.received }],
    messages: { ch1: [{ id: 't1', author: 'Jane Doe', sent: message.received, text: 'See the file', files: [{ name: 'Notes.msg', url: SHARED }], pictures: 0, webUrl: '' }] },
    links: { [SHARED]: link },
    ...chats,
  });
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files: { ...files, writeText: write, listDirectoryNames: async (path) => (path === 'kb/_archive' ? ok(archiveDays(files)) : files.listDirectoryNames(path)) },
    runFolders: { appendText: async (path, content) => write(path, `${files.written.get(path) ?? ''}${content}`), removeFolder: async () => ok(undefined) },
    pruneDisk: createPruneDiskFake(files, { busy }),
    prompt,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock,
    reader: library,
    mail: mailbox,
    group,
    todo: createTodoReaderFake(),
    team: createTeamReaderFake(),
    people: createPeopleReaderFake(),
    calendar: createCalendarReaderFake(calendar),
    notebook: createNotebookReaderFake(),
    list: createListReaderFake(),
    plan: createPlanReaderFake(),
    chat,
    ...pace,
    api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
  });
  return { ...deps, shown: prompt.shown };
};

export const run = async (files: FilesFake, over: Partial<UpdateInput>, world: World): Promise<string> => {
  const { runSync, shown } = programOver(files, over, world);
  await runSync({ ...RUN, ...over });
  return shown.join('\n');
};

// A prune of the archive and of nothing else.
export const archivePrune = (days: number): PruneRequest => ({
  days,
  dryRun: false,
  skip: PRUNE_KINDS.filter((kind) => kind !== 'archive'),
  keepFolders: [],
  keepList: new Set(),
});

export const pruneAlone = async (files: FilesFake, days: number, world: World): Promise<void> => {
  await programOver(files, {}, world).runPrune(archivePrune(days));
};

const cardOf = (files: FilesFake, name: string): readonly [string, string] =>
  [...files.written].find(([path]) => !path.includes('/_archive/') && path.endsWith(`/${name}.md`) && !path.endsWith(`/Saved/${name}.md`)) ?? ['', ''];

export type Source = { readonly name: string; readonly ask: Partial<RunSyncInput>; readonly state: string; readonly note: string };

export const SOURCES: ReadonlyArray<Source> = [
  ...['Seats.csv', 'Talk.msg', 'Old talk', 'Saved.eml', 'Notes.msg'].flatMap((note) => [
    { name: `${note} of a mail`, ask: { mailbox: true }, state: 'kb/Mailbox/.sync-state.json', note },
    { name: `${note} of a group inbox`, ask: { groupId: 'g1' }, state: 'kb/Group inboxes/Leads/.sync-state.json', note },
  ]),
  { name: 'a file that a chat links to', ask: { chats: true }, state: 'kb/Chats/.sync-state.json', note: 'Notes.msg' },
  { name: 'a file of a meeting', ask: { calendar: true }, state: 'kb/Calendar/.sync-state.json', note: 'Talk.msg' },
  { name: 'a file of a library', ask: { siteId: 's1', driveIds: ['d1'] }, state: 'kb/SharePoint sites/Papers/.sync-state.json', note: 'Notes.msg' },
];

export const WHOLE = 'Yes.\n\n> Shall we meet?';
const CUT = `Yes.\n\n${QUOTED}`;

export const worldOf = (text: string, changes: CalendarReaderSeed['changes'] = []): World => ({
  text,
  calendar: { changes, events: { e1: MEETING }, attachments: { e1: [{ id: 'a1', name: 'Talk.msg', contentType: '', size: 10 }] }, markdown: { a1: text } },
});

export const withoutMarks = (state: string): string =>
  JSON.stringify(JSON.parse(state, (key, value: unknown) => (['cutAsked', 'wholeLists', 'carriedMended', 'lacking'].includes(key) ? undefined : value)));

export const FOLDERS = {
  directories: { kb: ['Mailbox', 'Group inboxes', 'Chats', 'Calendar', 'SharePoint sites'], 'kb/Group inboxes': ['Leads'], 'kb/SharePoint sites': ['Papers'] },
};

// A copy of version 0.3.0 with the quoted mails cut, into whose note somebody wrote.
export const holding = async (source: Source, written: (note: string) => string): Promise<{ readonly files: FilesFake; readonly path: string; readonly held: string }> => {
  const files = createFilesFake(FOLDERS);
  await run(files, { ...source.ask, command: 'sync' }, worldOf(CUT, [{ id: 'e1', removed: false }]));
  const [path, note] = cardOf(files, source.note);
  const old = note.replace('Yes.\n\n> Shall we meet?', '<html><body><p>Yes.</p><p>Shall we meet?</p></body></html>');
  const held = written(old);
  if (held === old) throw new Error(`nothing to write into: ${path}`);
  files.written.set(path, held);
  await changeState(files, source.state, withoutMarks);
  return { files, path, held };
};

// What asks for the note again, with the mark of a repair that did not write it yet.
const marked = (state: string): string =>
  JSON.stringify(
    JSON.parse(state, (key, value: unknown) => {
      if (typeof value !== 'object' || value === null) return value;
      if ('conversationIds' in value) return { ...value, linkedVersions: {}, again: true };
      if ('hash' in value) return { ...value, versions: {}, hash: '', again: true };
      return 'outputs' in value && 'subject' in value ? { ...value, owed: true, again: true } : value;
    })
  );

export const waiting = async (source: Source): Promise<{ readonly files: FilesFake; readonly path: string; readonly held: string }> => {
  // A card with a refusal, which nothing but the mark tells from one of this version.
  const one = await holding(source, (note) => note.replace(/\n\n(?:<html><body><p>)?Yes\.[^]*/, ' throttled: busy\n\nAsk Ben\n'));
  const entry = { attempts: 3, asked: '1970-01-01', version: 'v', name: 'a', reason: 'throttled: busy', newest: message.received };
  const without = { attachments: {}, linked: {}, cutAsked: true, carriedMended: true, wholeLists: true };
  await changeState(one.files, source.state, (text) => {
    const state = JSON.parse(marked(text));
    const ids = Object.keys(state.threads ?? state.events ?? state.chats);
    return JSON.stringify({ ...state, ...without, retry: Object.fromEntries(ids.map((id) => [id, entry])) });
  });
  return one;
};

export const isMarked = (files: FilesFake, source: Source): boolean => (files.written.get(source.state) ?? '').includes('"again": ');

// The state of an item that version 0.3.0 gave up after three tries.
export const givenUp = (state: string): string =>
  JSON.stringify(
    JSON.parse(withoutMarks(state), (key, value: unknown) =>
      typeof value === 'object' && value !== null && 'attempts' in value ? { ...value, attempts: 3, asked: undefined } : value
    )
  );

export type Refused = { readonly kind: 'throttled' | 'transient' | 'permanent'; readonly message: string };

export const BUSY: Refused = { kind: 'throttled', message: 'busy' };

// The file does not come, and Microsoft gives this reason.
export const failing = (source: Source, refused: Refused): World => ({
  ...worldOf('Yes.'),
  mail: source.note === 'Notes.msg' ? {} : { failCalls: { attachmentMarkdown: refused, attachmentBytes: refused } },
  drive: { failItems: { i1: refused } },
  calendar: { ...worldOf('Yes.', [{ id: 'e1', removed: false }]).calendar, failAttachments: ['a1'] },
});
