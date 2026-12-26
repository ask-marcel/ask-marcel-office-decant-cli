import { describe, expect, it } from 'bun:test';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { ok } from '../domain/result.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import type { CalendarReaderSeed } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

type World = { readonly mail?: MailReaderSeed; readonly calendar?: CalendarReaderSeed };

// One run of the wired program, and what it shows on the screen.
const run = async (files: FilesFake, day: string, over: Partial<RunSyncInput>, { mail = {}, calendar = {} }: World): Promise<string> => {
  const prompt = createPromptFake([]);
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files,
    prompt,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake(`2026-09-${day}T10:00:00Z`),
    reader: createDriveReaderFake(),
    mail: createMailReaderFake({
      folders: [
        { id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 },
        { id: 'done', name: 'Done', childCount: 0, itemCount: 1 },
      ],
      ...mail,
    }),
    group: createGroupReaderFake(),
    calendar: createCalendarReaderFake(calendar),
    runFolders: { appendText: async (path, text) => files.writeText(path, `${files.written.get(path) ?? ''}${text}`), removeFolder: async () => ok(undefined) },
    chat: createChatReaderFake(),
    api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
  });
  await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1_000_000, concurrency: 1, dryRun: false, ...over });
  return prompt.shown.join('\n');
};

const MAIL: MailMessage = {
  ...{ id: 'm1', conversationId: 'c1', subject: 'Offsite', received: '2026-09-08T09:00:00Z', hasAttachments: true, from: { name: 'Jane Doe', address: 'jane@example.com' } },
  ...{ to: [], isDeleted: false, folderId: 'inbox', flag: 'notFlagged', isRead: false },
};
const FILE = { id: 'a1', name: 'Prices.csv', contentType: '', size: 10, isInline: false };
const mailWorld = (over: Partial<MailMessage> = {}, more: MailReaderSeed = {}): World => {
  const messages = [{ ...MAIL, ...over }];
  return {
    mail: { pages: [{ messages, skipped: 0, deltaLink: 'c' }], conversations: { c1: messages }, attachments: { m1: [FILE] }, attachmentTexts: { a1: '| a | b |' }, ...more },
  };
};

const EVENT: CalendarEvent = {
  ...{ id: 's', subject: 'Weekly sync', kind: 'seriesMaster', start: '2026-09-07T09:00:00Z', end: '2026-09-07T10:00:00Z', allDay: false, cancelled: false },
  ...{ organizer: undefined, attendees: [], location: '', joinUrl: '', webLink: '', recurrence: 'every week on Monday', response: 'accepted', categories: [] },
  ...{ hasAttachments: false, lastModified: '2026-09-01T10:00:00Z', body: '' },
};
const EXCEPTION: CalendarEvent = { ...EVENT, id: 'x', kind: 'exception', recurrence: '', seriesMasterId: 's', start: '2026-09-14T09:00:00Z', end: '2026-09-14T10:00:00Z' };
const calendarWorld = (changes: CalendarReaderSeed['changes'], exception: CalendarEvent = EXCEPTION): World => ({
  calendar: { changes, deltaLink: 'c', events: { s: EVENT, x: exception } },
});
const BOTH = ['s', 'x'].map((id) => ({ id, removed: false }));

const BUSY = { failCalls: { attachmentBytes: { kind: 'throttled', message: 'too many requests' } as const } };

const DAILY: ReadonlyArray<{ readonly name: string; readonly first: World; readonly then: World; readonly over: Partial<RunSyncInput> }> = [
  { name: 'a mail was read', first: mailWorld(), then: mailWorld({ isRead: true }), over: { mailbox: true } },
  { name: 'a mail got a flag', first: mailWorld(), then: mailWorld({ flag: 'flagged' }), over: { mailbox: true } },
  { name: 'a mail moved to another folder', first: mailWorld(), then: mailWorld({ folderId: 'done' }), over: { mailbox: true } },
  { name: 'a file of a mail comes after Microsoft was busy', first: mailWorld({}, BUSY), then: mailWorld({}, { pages: [] }), over: { mailbox: true } },
  { name: 'a meeting of a series was deleted', first: calendarWorld(BOTH), then: calendarWorld([{ id: 'x', removed: true }]), over: { calendar: true } },
  {
    name: 'a meeting of a series moved to another day',
    first: calendarWorld(BOTH),
    then: calendarWorld([{ id: 'x', removed: false }], { ...EXCEPTION, start: '2026-09-16T09:00:00Z', end: '2026-09-16T10:00:00Z', lastModified: '2026-09-09T10:00:00Z' }),
    over: { calendar: true },
  },
];

const notesOf = (files: FilesFake): Readonly<Record<string, string>> =>
  Object.fromEntries([...files.written].filter(([path]) => path.endsWith('.md') && !path.includes('_sync-report') && !path.includes('/_archive/')));

const isNote = (path: string): boolean => /\/(?:threads|2026-[\d-]+)\/.+\.md$/.test(path);

describe('a run with no repair to make', () => {
  for (const { name, first, then, over } of DAILY) {
    it(`writes a note again as it always did, and copies it first only when somebody wrote in it, when ${name}`, async () => {
      const [plain, own] = [createFilesFake({ directories: { kb: ['Mailbox', 'Calendar'] } }), createFilesFake({ directories: { kb: ['Mailbox', 'Calendar'] } })];
      for (const files of [plain, own]) await run(files, '10', { command: 'sync', ...over }, first);
      const before = notesOf(plain);
      for (const [path, note] of own.written) if (isNote(path)) own.written.set(path, `${note}\nAsk Ben\n`);
      for (const files of [plain, own]) await run(files, '11', {}, then);

      const [now, theirs] = [notesOf(plain), notesOf(own)];
      const again = Object.keys(now).filter((path) => isNote(path) && now[path] !== before[path]);
      expect(again.length).toBeGreaterThan(0);
      expect(again.map((path) => theirs[path])).toEqual(again.map((path) => now[path]));
      const aside = (files: FilesFake): ReadonlyArray<string> => [...files.written.keys()].filter((path) => path.includes('/_archive/'));
      const held = again.filter((path) => before[path] !== undefined);
      expect(held.map((path) => own.written.get(path.replace('kb/', 'kb/_archive/2026-09-11/')))).toEqual(held.map((path) => `${before[path] ?? ''}\nAsk Ben\n`));
      expect(held.filter((path) => aside(plain).some((one) => one.endsWith(path.slice('kb/'.length))))).toStrictEqual([]);
      expect(own.written.get('kb/_sync-report.md')).not.toContain('somebody had written');
    });
  }
});
