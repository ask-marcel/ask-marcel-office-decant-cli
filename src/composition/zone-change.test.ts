import { describe, expect, it } from 'bun:test';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import type { ChannelPost } from '../domain/channel-post.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { err } from '../domain/result.ts';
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
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import { buildDeps } from './build-deps.ts';
import { readKeptConfig } from './kept-zone.ts';

// One item at each edge of a day, in UTC and in both other zones. `before` is what the store holds when
// its zone changes, `after` is what comes later.
const BEFORE = ['2026-12-20T02:00:00Z', '2026-12-20T18:00:00Z', '2026-12-21T02:00:00Z', '2026-12-21T18:00:00Z'];
const AFTER = ['2026-12-21T19:30:00Z', '2026-12-22T01:00:00Z', '2026-12-22T17:00:00Z', '2026-12-23T03:00:00Z'];
const LATER = ['2026-12-23T18:00:00Z', '2026-12-24T02:00:00Z'];

const textOf = (at: string): string => `written at ${at.replaceAll(/\W/g, '')}`;

const EVERY = [...BEFORE, ...AFTER, ...LATER];

const last = (moments: ReadonlyArray<string>): string => moments.at(-1) ?? '';

const chatMessage = (sent: string): ChatMessage => ({ id: `chat-${sent}`, author: 'Jane Doe', sent, text: textOf(sent), files: [], pictures: 0, webUrl: '' });

const mail = (received: string): MailMessage => ({
  id: `mail-${received}`,
  conversationId: 'conversation-1',
  subject: 'Offsite',
  received,
  hasAttachments: false,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
});

const post = (created: string, moved: string): ChannelPost => ({
  id: `post-${created}`,
  subject: 'Offsite',
  author: 'Jane Doe',
  created,
  lastModified: moved,
  deleted: false,
  webUrl: '',
  preview: '',
});

const event = (start: string, moved: string): CalendarEvent => ({
  id: `event-${start}`,
  subject: 'Offsite',
  kind: 'singleInstance',
  start,
  end: start,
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
  hasAttachments: false,
  lastModified: moved,
  body: `<p>${textOf(start)}</p>`,
});

const TEAM = { id: 'team-1', name: 'Events' };
const CHANNEL = { id: 'channel-1', name: 'General' };

// One run over everything written so far. Each post and each event also changes at each run, as a reply
// or an edit does, so its note is written again.
const run = async (files: FilesFake, moments: ReadonlyArray<string>, timezone: string, only: ReadonlyArray<'mailbox' | 'calendar' | 'chats' | 'team'>): Promise<boolean> => {
  const config = await readKeptConfig({ env: {}, interactive: false, timezone, machineTimezone: 'UTC' }, files);
  const deps = buildDeps(config, {
    files,
    prompt: createPromptFake([]),
    logger: createLoggerFake(),
    clock: createClockFake(),
    reader: createDriveReaderFake(),
    group: createGroupReaderFake(),
    todo: createTodoReaderFake(),
    people: createPeopleReaderFake(),
    notebook: createNotebookReaderFake(),
    list: createListReaderFake(),
    plan: createPlanReaderFake(),
    mail: createMailReaderFake({
      folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: moments.length }],
      pages: [{ messages: moments.map(mail), skipped: 0, deltaLink: `cursor-${moments.length}` }],
      conversations: { 'conversation-1': moments.map(mail) },
      bodies: Object.fromEntries(moments.map((at) => [`mail-${at}`, textOf(at)])),
    }),
    calendar: createCalendarReaderFake({
      changes: moments.map((at) => ({ id: `event-${at}`, removed: false })),
      deltaLink: 'https://graph.microsoft.com/delta',
      events: Object.fromEntries(moments.map((at) => [`event-${at}`, event(at, last(moments))])),
    }),
    team: createTeamReaderFake({
      teams: [TEAM],
      channels: { [TEAM.id]: [CHANNEL] },
      posts: { [CHANNEL.id]: moments.map((at) => post(at, last(moments))) },
      markdown: Object.fromEntries(moments.map((at) => [`post-${at}`, textOf(at)])),
    }),
    chat: createChatReaderFake({
      chats: [{ id: 'chat-1', kind: 'group', topic: 'Offsite', members: ['Jane Doe'], lastMessageAt: last(moments) }],
      messages: { 'chat-1': moments.map(chatMessage) },
    }),
  });
  const common = { command: 'sync' as const, driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false, since: 'all' as const };
  const ran = await deps.runSync({
    ...common,
    ...(only.includes('mailbox') ? { mailbox: true } : {}),
    ...(only.includes('calendar') ? { calendar: true } : {}),
    ...(only.includes('chats') ? { chats: true } : {}),
    ...(only.includes('team') ? { teamId: TEAM.id } : {}),
  });
  return ran.ok;
};

const ALL = ['mailbox', 'calendar', 'chats', 'team'] as const;

// The current notes of one folder that hold each text, the archive left out.
const notesWith = (files: FilesFake, folder: string, moments: ReadonlyArray<string>): ReadonlyArray<number> => {
  const notes = [...files.written].filter(([path]) => path.startsWith(`kb/${folder}/`) && path.endsWith('.md')).map(([, text]) => text);
  return moments.map((at) => notes.filter((text) => text.includes(textOf(at))).length);
};

const ONCE = (moments: ReadonlyArray<string>): ReadonlyArray<number> => moments.map(() => 1);

const FOLDERS = ['Mailbox', 'Calendar', 'Teams', 'Chats'];

describe('a knowledge base that changes its zone', () => {
  it.each([
    ['UTC', 'America/New_York'],
    ['UTC', 'Asia/Shanghai'],
    ['Pacific/Kiritimati', 'Pacific/Pago_Pago'],
    ['Pacific/Pago_Pago', 'Pacific/Kiritimati'],
  ])('from %s to %s holds each mail, event, post and chat message in one current note, in that run and in the ones after it', async (from, to) => {
    const files = createFilesFake({ directories: { kb: [] } });
    expect(await run(files, BEFORE, from, ALL)).toBe(true);

    expect(await run(files, [...BEFORE, ...AFTER], to, ALL)).toBe(true);
    expect(FOLDERS.map((folder) => notesWith(files, folder, [...BEFORE, ...AFTER]))).toEqual(FOLDERS.map(() => ONCE([...BEFORE, ...AFTER])));

    expect(await run(files, EVERY, '', ALL)).toBe(true);
    expect(FOLDERS.map((folder) => notesWith(files, folder, EVERY))).toEqual(FOLDERS.map(() => ONCE(EVERY)));
  });

  it('and changes it back holds each chat message in one current note', async () => {
    const files = createFilesFake({ directories: { kb: [] } });
    expect(await run(files, BEFORE, 'UTC', ['chats'])).toBe(true);
    expect(await run(files, [...BEFORE, ...AFTER], 'America/New_York', ['chats'])).toBe(true);
    expect(await run(files, EVERY, 'Asia/Shanghai', ['chats'])).toBe(true);

    expect(notesWith(files, 'Chats', EVERY)).toEqual(ONCE(EVERY));
  });

  it('in a run that leaves the chats out, with chats of an earlier version, still holds each chat message in one current note', async () => {
    const files = createFilesFake({ directories: { kb: [] } });
    expect(await run(files, BEFORE, 'UTC', ['chats'])).toBe(true);
    const path = 'kb/Chats/.sync-state.json';
    const { zone, ...earlier } = JSON.parse(files.written.get(path) ?? '{}') as Record<string, unknown>;
    await files.writeText(path, JSON.stringify(earlier));

    expect(await run(files, BEFORE, 'America/New_York', ['calendar'])).toBe(true);
    expect(await run(files, [...BEFORE, ...AFTER], '', ['chats'])).toBe(true);

    expect(zone).toBe('UTC');
    expect(notesWith(files, 'Chats', [...BEFORE, ...AFTER])).toEqual(ONCE([...BEFORE, ...AFTER]));
  });

  // A Mac gives some zones their old name, and Windows and Linux the present one. One knowledge base can be used on both.
  it.each(['', 'Asia/Kolkata'])('and was used on a system with the old name of its zone keeps one note for each item (--timezone "%s")', async (asked) => {
    const files = createFilesFake({ directories: { kb: [] } });
    expect(await run(files, BEFORE, 'Asia/Kolkata', ALL)).toBe(true);
    for (const [path, text] of files.written) await files.writeText(path, text.replaceAll('Asia/Kolkata', 'Asia/Calcutta'));

    expect(await run(files, EVERY, asked, ALL)).toBe(true);

    expect(FOLDERS.map((folder) => notesWith(files, folder, EVERY))).toEqual(FOLDERS.map(() => ONCE(EVERY)));
    expect(files.written.get('kb/Chats/.sync-state.json')).not.toContain('cuts');
  });

  // Nothing says the old zone once the run counts in the new one, so the run stops before it writes.
  it.each(['.sync-state.json', '.sync-settings.json'])('stops with nothing written when %s fails, and loses no chat message when it is run again', async (name) => {
    const files = createFilesFake({ directories: { kb: [] } });
    expect(await run(files, BEFORE, 'Asia/Shanghai', ['chats'])).toBe(true);
    const path = 'kb/Chats/.sync-state.json';
    const { zone, ...earlier } = JSON.parse(files.written.get(path) ?? '{}') as Record<string, unknown>;
    await files.writeText(path, JSON.stringify(earlier));
    const before = new Map(files.written);
    const failing: FilesFake = {
      ...files,
      readText: async (at) => (name === '.sync-settings.json' && at.endsWith(name) ? err({ kind: 'read-failed', path: at, message: 'busy' }) : files.readText(at)),
      writeText: async (at, text) => (at === path && name === '.sync-state.json' ? err({ kind: 'write-failed', path: at, message: 'busy' }) : files.writeText(at, text)),
    };

    expect(await run(failing, [...BEFORE, ...AFTER], 'America/New_York', ALL)).toBe(false);
    expect(files.written).toEqual(before);

    expect(await run(files, [...BEFORE, ...AFTER], 'America/New_York', ALL)).toBe(true);
    expect(zone).toBe('Asia/Shanghai');
    expect(notesWith(files, 'Chats', [...BEFORE, ...AFTER])).toEqual(ONCE([...BEFORE, ...AFTER]));
  });
});
