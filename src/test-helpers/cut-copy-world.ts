import type { CalendarEvent } from '../domain/calendar-event.ts';
import type { ChannelPost } from '../domain/channel-post.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { err, ok } from '../domain/result.ts';
import { createCalendarReaderFake } from './calendar-reader-fake.ts';
import { createChatReaderFake } from './chat-reader-fake.ts';
import { createClockFake } from './clock-fake.ts';
import { createDriveReaderFake } from './drive-reader-fake.ts';
import { createGroupReaderFake } from './group-reader-fake.ts';
import { createListReaderFake } from './list-reader-fake.ts';
import { createLoggerFake } from './logger-fake.ts';
import { createMailReaderFake } from './mail-reader-fake.ts';
import type { MailReaderSeed } from './mail-reader-fake.ts';
import { createNotebookReaderFake } from './notebook-reader-fake.ts';
import { createPeopleReaderFake } from './people-reader-fake.ts';
import { createPlanReaderFake } from './plan-reader-fake.ts';
import { createProgressFake } from './progress-fake.ts';
import { createPromptFake } from './prompt-fake.ts';
import { createTeamReaderFake } from './team-reader-fake.ts';
import { createTodoReaderFake } from './todo-reader-fake.ts';
import type { ArchiveEntry, DriveReader } from '../use-cases/ports/drive-reader.ts';
import type { Files } from '../use-cases/ports/files.ts';
import type { MailReader } from '../use-cases/ports/mail-reader.ts';
import type { CalendarReader } from '../use-cases/ports/calendar-reader.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import { buildDeps } from '../composition/build-deps.ts';
import { readConfig } from '../composition/config.ts';

const CONFIG = readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' });
// A copy that version 0.3.0 made, with something in it for each repair that this version makes one time.
const SENT = '2026-09-08T09:00:00Z';
export const SITE = { id: 's1', name: 'Papers', webUrl: 'https://contoso.sharepoint.com/sites/papers' };

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const urlOf = (name: string): string => `${SITE.webUrl}/${name}`;
const linkTo = (name: string): { url: string; driveId: string; itemId: string; name: string } => ({ url: urlOf(name), driveId: 'd1', itemId: name, name });
const table = <T>(keys: ReadonlyArray<string>, value: (key: string) => T): Readonly<Record<string, T>> => Object.fromEntries(keys.map((key) => [key, value(key)]));

// What version 0.3.0 made of each file, and what this version makes of it: it cut the first two and a mail in a
// zip, left out all pictures, and was refused the last two.
const NAMES = ['Seats.csv', 'Talk.msg', 'Saved.eml', 'Costs.xlsx', 'Scan.pdf', 'Pack.zip', 'Lost.docx', 'Shut.docx'];
const LINKED = ['Talk.msg', 'Seats.csv', 'Saved.eml', 'Shut.docx'];
const QUOTED = 'Yes.\n\n[Quoted reply chain removed — pass --keep-quoted true to include it]';
const WHOLE = 'Yes.\n\n> Shall we meet?';
const OMITTED = "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the 50,000-cell guard_";
const LARGE = '_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._';
const BY_030: Readonly<Record<string, string>> = { 'Seats.csv': OMITTED, 'Talk.msg': QUOTED, 'Scan.pdf': '' };
const NOW: Readonly<Record<string, string>> = { 'Seats.csv': LARGE, 'Talk.msg': WHOLE, 'Scan.pdf': '' };
const textOf = (name: string, by030: boolean): string => (by030 ? BY_030 : NOW)[name] ?? `text of ${name}`;
const INNER = 'Subject: Inner\r\n\r\nInner yes.\n\n> Inner quoted';
const SAVED = [
  'Subject: Talk\r\nContent-Type: multipart/mixed; boundary="B"\r\n',
  '--B\r\nContent-Type: text/plain\r\n\r\nYes.',
  '--B\r\nContent-Type: text/plain; name="Plan.txt"\r\nContent-Disposition: attachment; filename="Plan.txt"\r\n\r\nPlan',
  `--B\r\nContent-Type: message/rfc822; name="Inner.eml"\r\nContent-Disposition: attachment; filename="Inner.eml"\r\n\r\n${INNER}`,
  '--B--',
].join('\r\n');
const PICTURE = { path: 'xl/media/image1.png', bytes: new Uint8Array([1, 2]) };

const message = (id: string): MailMessage => ({
  id,
  conversationId: `c-${id}`,
  subject: `Offsite ${id}`,
  received: SENT,
  hasAttachments: true,
  from: { name: 'Jane', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
});
const event = (id: string): CalendarEvent => ({
  id,
  subject: `Meeting ${id}`,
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
  lastModified: SENT,
  body: '',
});
const post = (id: string): ChannelPost => ({ id, subject: `Post ${id}`, author: 'Jane', created: SENT, lastModified: SENT, deleted: false, webUrl: '', preview: id });
const item = (name: string): DriveItem => ({ id: name, name, kind: 'file', size: 10, path: name, lastModified: SENT, cTag: 'v1', webUrl: urlOf(name) });

const BUSY = err({ kind: 'throttled' as const, message: 'busy' });

// Of the mailbox and the group: version 0.3.0 did not get one attachment, and wrote down nothing of it.
const refusing = <R extends Pick<MailReader, 'attachmentBytes'>>(reader: R, by030: boolean): R => ({
  ...reader,
  attachmentBytes: async (messageId: string, id: string) => (by030 && id === 'Lost.docx' ? BUSY : reader.attachmentBytes(messageId, id)),
});

const mailSeed = (ids: ReadonlyArray<string>, by030: boolean): MailReaderSeed => {
  const files = NAMES.map((name) => ({ id: name, name, kind: 'file' as const, contentType: '', size: 10, isInline: false }));
  const attached = { id: 'old', name: 'Old talk', kind: 'item' as const, contentType: '', size: 10, isInline: false };
  return {
    conversations: Object.fromEntries(ids.flatMap((id) => [`c-${id}`, `g1|c-${id}`].map((key) => [key, [message(id)]]))),
    bodies: table(ids, () => LINKED.map(urlOf).join(' and ')),
    attachments: table(ids, () => [...files, attached]),
    attachmentTexts: { ...table(NAMES, (name) => textOf(name, by030)), old: by030 ? QUOTED : WHOLE },
    attachmentRaw: table(NAMES, (name) => (name === 'Saved.eml' ? SAVED : `raw ${name}`)),
    attachmentImages: by030 ? {} : { 'Costs.xlsx': [PICTURE], 'Scan.pdf': [PICTURE] },
    // The mail that was lost links to nothing, so each linked file has the same first place in every run.
    links: table(ids, (id) => (id === 'm2' ? [] : LINKED.map(linkTo))),
  };
};

const mailReader = (seed: MailReaderSeed, listed: ReadonlyArray<string>, by030: boolean): MailReader => ({
  ...refusing(createMailReaderFake({ folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }], ...seed }), by030),
  folderDelta: async () => ok({ messages: listed.map(message), skipped: 0, deltaLink: 'cursor' }),
  deltaFrom: async () => ok({ messages: [], skipped: 0, deltaLink: 'cursor' }),
});

const driveReader = (by030: boolean): DriveReader => {
  const members: ReadonlyArray<ArchiveEntry> = [
    { path: 'In.eml', text: by030 ? QUOTED : WHOLE },
    { path: 'Notes.txt', text: 'Notes' },
  ];
  const drive = createDriveReaderFake({
    sites: [SITE],
    drives: [{ id: 'd1', name: 'Documents' }],
    items: table(NAMES, item),
    markdown: table(NAMES, (name) => textOf(name, by030)),
    bytes: { 'Saved.eml': bytes(SAVED) },
    archiveEntries: members,
    images: by030 ? {} : { 'Costs.xlsx': [PICTURE], 'Scan.pdf': [PICTURE] },
  });
  return {
    ...drive,
    delta: async () => ok({ items: NAMES.map(item), skipped: 0, deltaLink: 'cursor' }),
    deltaFrom: async () => ok({ items: [], skipped: 0, deltaLink: 'cursor' }),
    markdown: async (ref, options) => {
      if (by030 && ref.itemId === 'Lost.docx') return BUSY;
      if (by030 && ref.itemId === 'Shut.docx') return err({ kind: 'permanent', status: 403, message: 'accessDenied' });
      if (!by030) options?.onBytes?.(bytes(ref.itemId));
      return drive.markdown(ref, options);
    },
    localMarkdown: async (path) => ok(path.endsWith('Scan.pdf') ? '' : textOf('Talk.msg', by030)),
  };
};

// Version 0.3.0 read a part of the files of the last event, and gave up the last chat and the last post.
const chatReader = (by030: boolean): ReturnType<typeof createChatReaderFake> => {
  const chats = ['h1', 'h2'].map((id) => ({ id, kind: 'group' as const, topic: `Chat ${id}`, members: [], lastMessageAt: SENT }));
  const files = NAMES.map((name) => ({ name, url: urlOf(name) }));
  return createChatReaderFake({
    chats,
    messages: table(['h1', 'h2'], (id) => [{ id: `t-${id}`, author: 'Jane', sent: SENT, text: 'See', files, pictures: 0, webUrl: '' }]),
    failMessagesOf: by030 ? { h2: { kind: 'permanent', message: 'refused' } } : {},
    links: Object.fromEntries(NAMES.map((name) => [urlOf(name), linkTo(name)])),
  });
};

const calendarReader = (first: boolean, by030: boolean): CalendarReader => {
  const ids = ['e1', 'e2'];
  const third = by030 ? ['Costs.xlsx'] : ['Costs.xlsx', 'Plan.docx'];
  const files = (id: string): ReadonlyArray<string> => (id === 'e2' ? third : ['Seats.csv', 'Talk.msg', 'Plan.docx', 'Costs.xlsx']);
  const calendar = createCalendarReaderFake({
    changes: first ? ids.map((id) => ({ id, removed: false })) : [],
    deltaLink: 'cursor',
    events: table(ids, event),
    attachments: table(ids, (id) => files(id).map((name) => ({ id: name, name, contentType: '', size: 10 }))),
    markdown: table([...NAMES, 'Plan.docx'], (name) => textOf(name, by030)),
  });
  return {
    ...calendar,
    attachmentMarkdown: async (id, name, onBytes) => {
      if (!by030) onBytes?.(bytes(name));
      return calendar.attachmentMarkdown(id, name);
    },
  };
};

export type CutCopyRun = { readonly files: Files; readonly now: string; readonly by030: boolean; readonly ask: Partial<RunSyncInput> };

// One run of the wired program on this disk: as version 0.3.0 left its files, or as this version makes them.
export const runCutCopy = async ({ files, now, by030, ask }: CutCopyRun): Promise<void> => {
  const first = ask.command === 'sync';
  const listed = by030 ? ['m1'] : ['m1', 'm2'];
  const seed = mailSeed(listed, by030);
  const threads = listed.map((id) => ({ id: `c-${id}`, topic: `Offsite ${id}`, lastDelivered: SENT, hasAttachments: true }));
  const media = [{ path: PICTURE.path, base64: 'AQI=' }];
  const deps = buildDeps(CONFIG, {
    files,
    prompt: createPromptFake([]),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake(now),
    reader: driveReader(by030),
    mail: mailReader(seed, listed, by030),
    group: refusing(createGroupReaderFake({ groups: [{ id: 'g1', name: 'Leads', mail: 'leads@example.com' }], threads: { g1: threads }, ...seed }), by030),
    todo: createTodoReaderFake(),
    team: createTeamReaderFake({
      teams: [{ id: 't1', name: 'Crew' }],
      channels: { t1: [{ id: 'c1', name: 'General' }] },
      posts: { c1: ['p1', 'p2'].map(post) },
      postsFrom: { cursor: [] },
      failPosts: by030 ? ['p2'] : [],
      deltaLinks: { c1: 'cursor' },
    }),
    people: createPeopleReaderFake(),
    calendar: calendarReader(first, by030),
    notebook: createNotebookReaderFake(),
    list: createListReaderFake(),
    plan: createPlanReaderFake(),
    chat: chatReader(by030),
    api: {
      graph: {},
      fs: {},
      sleep: async () => undefined,
      commands: { 'extract-local-file-images': { execute: async () => ok({}), executeLocal: async () => ok(by030 ? { count: 0, media: [] } : { count: 1, media }) } },
    },
  });
  await deps.runSync({ command: 'update', driveIds: [], maxBytes: 100_000, concurrency: 2, dryRun: false, ...ask });
};
