import { describe, expect, it } from 'bun:test';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import type { CalendarReaderSeed } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createListReaderFake } from '../test-helpers/list-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createPeopleReaderFake } from '../test-helpers/people-reader-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import type { StepError } from '../use-cases/ports/step-error.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const RUN: RunSyncInput = { command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false };
const QUOTED = '[Quoted reply chain removed — pass --keep-quoted true to include it]';
const TABLE = "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the 50,000-cell guard — read it with the get-excel command_";
const SHARED = 'https://contoso.sharepoint.com/sites/papers/Notes.msg';

const message: MailMessage = {
  id: 'm1',
  conversationId: 'c1',
  subject: 'Offsite',
  received: '2026-09-08T09:00:00Z',
  hasAttachments: true,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
};
const MEETING: CalendarEvent = {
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

type Source = {
  readonly name: string;
  readonly ask: Partial<RunSyncInput>;
  readonly state: string;
  readonly cards: ReadonlyArray<string>;
  // Whether a file that stays refused is asked for on the two days after its three tries.
  readonly afterThree: readonly [boolean, boolean];
};

const SOURCES: ReadonlyArray<Source> = [
  {
    name: 'Mailbox',
    ask: { mailbox: true },
    state: 'kb/Mailbox/.sync-state.json',
    cards: ['Seats.csv', 'Talk.msg', 'Old talk', 'Saved.eml', 'Notes.msg'],
    afterThree: [false, false],
  },
  {
    name: 'Leads (group inbox)',
    ask: { groupId: 'g1' },
    state: 'kb/Group inboxes/Leads/.sync-state.json',
    cards: ['Seats.csv', 'Talk.msg', 'Old talk', 'Saved.eml', 'Notes.msg'],
    afterThree: [false, false],
  },
  { name: 'Chats', ask: { chats: true }, state: 'kb/Chats/.sync-state.json', cards: ['Notes.msg'], afterThree: [true, true] },
];

type World = { readonly text: string; readonly mail?: MailReaderSeed; readonly drive?: DriveReaderSeed; readonly calendar?: CalendarReaderSeed; readonly now?: string };
type Ran = { readonly shown: string; readonly calls: ReadonlyArray<string> };

const run = async (files: FilesFake, over: Partial<RunSyncInput>, { text, mail = {}, drive = {}, calendar, now = '2026-09-10T10:00:00Z' }: World): Promise<Ran> => {
  const prompt = createPromptFake([]);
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
    threads: { g1: [{ id: 'c1', topic: 'Offsite', lastDelivered: message.received, hasAttachments: true }] },
    ...seed,
  });
  const library = createDriveReaderFake({ items: { i1: item }, markdown: { i1: text }, ...drive });
  const chat = createChatReaderFake({
    chats: [{ id: 'ch1', kind: 'group', topic: 'Offsite', members: [], lastMessageAt: message.received }],
    messages: { ch1: [{ id: 't1', author: 'Jane Doe', sent: message.received, text: 'See the file', files: [{ name: 'Notes.msg', url: SHARED }], pictures: 0, webUrl: '' }] },
    links: { [SHARED]: link },
  });
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files,
    prompt,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake(now),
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
    api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
  });
  await deps.runSync({ ...RUN, ...over });
  return { shown: JSON.stringify(prompt), calls: [...mailbox.calls, ...group.calls, ...library.calls, ...chat.calls] };
};

const cardOf = (files: FilesFake, name: string): readonly [string, string] =>
  [...files.written].find(([path]) => !path.includes('/_archive/') && path.endsWith(`/${name}.md`) && !path.endsWith(`/Saved/${name}.md`)) ?? ['', ''];

// The copy as version 0.3.0 left it: each card without the part, a saved mail with its raw HTML, and no mark.
const leftBy030 = async (source: Source): Promise<FilesFake> => {
  const files = createFilesFake({ directories: { kb: ['Mailbox', 'Group inboxes', 'Chats'], 'kb/Group inboxes': ['Leads'] } });
  await run(files, { ...source.ask, command: 'sync' }, { text: `Yes.\n\n${QUOTED}` });
  const old = { 'Seats.csv': [QUOTED, TABLE], 'Saved.eml': ['Yes.\n\n> Shall we meet?', '<html><body><p>Yes.</p></body></html>'] } as const;
  for (const [name, [now, then]] of Object.entries(old)) {
    const [path, text] = cardOf(files, name);
    if (path !== '') files.written.set(path, text.replace(now, then));
  }
  files.written.set(source.state, JSON.stringify({ ...JSON.parse(files.written.get(source.state) ?? ''), cutAsked: undefined }));
  return files;
};

const filesAsked = (ran: Ran): ReadonlyArray<string> => ran.calls.filter((call) => /^(attachment[A-Z]|markdown|bytes)/.test(call));

const WHOLE: World = { text: 'Yes.\n\n> Shall we meet?' };

const LAPSED = { kind: 'auth', message: 'the sign-in ended' } as const;
const DENIED = { kind: 'permanent', status: 403, message: 'ErrorAccessDenied: refused' } as const;
const REFUSED: World = { ...WHOLE, mail: { failCalls: { attachmentBytes: DENIED, attachmentMarkdown: DENIED } }, drive: { failItems: { i1: DENIED } } };

describe('the first update of a copy whose files version 0.3.0 cut', () => {
  for (const source of SOURCES) {
    it(`reads the files of ${source.name} once more, says it, and does so one time`, async () => {
      const files = await leftBy030(source);
      const before = source.cards.map((name) => cardOf(files, name)[0]);

      const first = await run(files, {}, WHOLE);
      const second = await run(files, {}, WHOLE);

      for (const name of source.cards) expect(cardOf(files, name)[1]).toContain('> Shall we meet?');
      expect(source.cards.map((name) => cardOf(files, name)[0])).toEqual(before);
      expect(files.moves).toHaveLength(0);
      expect(first.shown).toContain(`${source.cards.length === 1 ? '1 file' : '5 files'} of ${source.name}, copied before`);
      expect(second.shown).not.toContain('copied before');
      expect(filesAsked(second)).toStrictEqual([]);
    });

    it(`keeps the cards of ${source.name} and tries as often as for any other file while Microsoft refuses them`, async () => {
      const files = await leftBy030(source);
      const before = source.cards.map((name) => cardOf(files, name)[1]);

      const refused: Ran[] = [];
      for (let day = 10; day < 15; day += 1) refused.push(await run(files, {}, { ...REFUSED, now: `2026-09-${day}T10:00:00Z` }));

      expect(source.cards.map((name) => cardOf(files, name)[1])).toEqual(before);
      expect(refused.map((ran) => ran.shown.includes('copied before'))).not.toContain(true);
      expect(refused.map((ran) => filesAsked(ran).length > 0)).toEqual([true, true, true, ...source.afterThree]);
    });

    it(`leaves the cards of ${source.name} to the next run after a dry run or a run that stopped`, async () => {
      const files = await leftBy030(source);

      await run(files, { dryRun: true }, WHOLE);
      await run(files, {}, { ...WHOLE, mail: { failWith: LAPSED }, drive: { failWith: LAPSED } });
      expect(source.cards.map((name) => cardOf(files, name)[1].includes('> Shall we meet?'))).not.toContain(true);

      await run(files, {}, WHOLE);
      for (const name of source.cards) expect(cardOf(files, name)[1]).toContain('> Shall we meet?');
    });

    it(`puts no row in the change file for ${source.name}, since nothing changed at the source`, async () => {
      const files = await leftBy030(source);
      const rows: unknown[] = [];

      const recordChanges = async (changes: ReadonlyArray<unknown>): Promise<Result<void, StepError>> => {
        rows.push(...changes);
        return ok(undefined);
      };
      await run(files, { recordChanges }, WHOLE);

      expect(rows).toStrictEqual([]);
    });
  }

  it('reads a file that two mail threads carried once more for each of them', async () => {
    const other: MailMessage = { ...message, id: 'm2', conversationId: 'c2', subject: 'Second offsite' };
    const [mailbox] = SOURCES;
    const both = (text: string): World => ({
      text,
      mail: {
        conversations: { c1: [message], c2: [other] },
        pages: [{ messages: [message, other], skipped: 0, deltaLink: 'cursor' }],
        attachments: { m1: [file('a1', 'Talk.msg')], m2: [file('a1', 'Talk.msg')] },
        attachmentTexts: { a1: text },
        bodies: {},
      },
    });
    const files = createFilesFake({ directories: { kb: ['Mailbox'] } });
    await run(files, { ...mailbox?.ask, command: 'sync' }, both(QUOTED));
    const state = mailbox?.state ?? '';
    files.written.set(state, JSON.stringify({ ...JSON.parse(files.written.get(state) ?? ''), cutAsked: undefined }));

    const ran = await run(files, {}, { ...both(WHOLE.text), mail: { ...both(WHOLE.text).mail, pages: [] } });

    const cards = [...files.written].filter(([path]) => path.endsWith('/Talk.msg.md'));
    expect(cards.map(([, text]) => text.includes('> Shall we meet?'))).toEqual([true, true]);
    expect(ran.shown).toContain('2 files of Mailbox, copied before');
    expect(files.moves).toHaveLength(0);
  });

  it('says nothing of an attached and a linked mail that had lost nothing, also when their cards have other words now', async () => {
    const [mailbox] = SOURCES;
    const PART = 'Content-Type: application/pdf; name="Plan.pdf"\r\nContent-Disposition: attachment; filename="Plan.pdf"\r\n\r\n%PDF';
    const raw = `Subject: Talk\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n--B\r\nContent-Type: text/plain\r\n\r\nYes.\r\n--B\r\n${PART}\r\n--B--`;
    const world: World = {
      ...WHOLE,
      mail: { attachments: { m1: [file('a4', 'Saved.eml')] }, attachmentRaw: { a4: raw }, links: { m1: [{ ...link, name: 'Talk.eml' }] } },
      drive: { items: { i1: { ...item, name: 'Talk.eml', path: 'Talk.eml' } }, bytes: { i1: new TextEncoder().encode(raw) } },
    };
    const files = createFilesFake({ directories: { kb: ['Mailbox'] } });
    await run(files, { ...mailbox?.ask, command: 'sync' }, world);
    const state = mailbox?.state ?? '';
    files.written.set(state, JSON.stringify({ ...JSON.parse(files.written.get(state) ?? ''), cutAsked: undefined }));
    for (const name of ['Saved.eml', 'Talk.eml']) {
      const [path, text] = cardOf(files, name);
      files.written.set(path, text.replace('Yes.', 'Yes, in the words of 0.3.0.'));
    }

    const ran = await run(files, {}, world);

    for (const name of ['Saved.eml', 'Talk.eml']) expect(cardOf(files, name)[1]).not.toContain('in the words of 0.3.0');
    expect(ran.shown).not.toContain('copied before');
  });

  it('counts a linked mail that brings a file it had lost, whose card says the same words', async () => {
    const [mailbox] = SOURCES;
    const PART = 'Content-Type: text/plain; name="Plan.txt"\r\nContent-Disposition: attachment; filename="Plan.txt"\r\n\r\nPlan';
    const raw = `Subject: Talk\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n--B\r\nContent-Type: text/plain\r\n\r\nYes.\r\n--B\r\n${PART}\r\n--B--`;
    const world: World = {
      ...WHOLE,
      mail: { attachments: {}, links: { m1: [{ ...link, name: 'Talk.EML' }] } },
      drive: { items: { i1: { ...item, name: 'Talk.EML', path: 'Talk.EML' } }, bytes: { i1: new TextEncoder().encode(raw) } },
    };
    const files = createFilesFake({ directories: { kb: ['Mailbox'] } });
    await run(files, { ...mailbox?.ask, command: 'sync' }, world);
    const state = mailbox?.state ?? '';
    const isPlan = (path: unknown): boolean => String(path).includes('/_linked/Talk/Plan');
    const lost = JSON.parse(files.written.get(state) ?? '', (_, value: unknown) => (Array.isArray(value) ? value.filter((path) => !isPlan(path)) : value));
    files.written.set(state, JSON.stringify({ ...lost, cutAsked: undefined }));

    const ran = await run(files, {}, world);

    expect(files.written.get(state)).toContain('/_linked/Talk/Plan');
    expect(ran.shown).toContain('1 file of Mailbox, copied before');
  });

  it('reads the files of a meeting once more and says it on the screen', async () => {
    const state = 'kb/Calendar/.sync-state.json';
    const calendar = (text: string): CalendarReaderSeed => ({
      changes: [{ id: 'e1', removed: false }],
      events: { e1: MEETING },
      attachments: { e1: [{ id: 'a1', name: 'Talk.msg', contentType: '', size: 10 }] },
      markdown: { a1: text },
    });
    const files = createFilesFake({ directories: { kb: ['Calendar'] } });
    await run(files, { command: 'sync', calendar: true }, { ...WHOLE, calendar: calendar(QUOTED) });
    files.written.set(state, JSON.stringify({ ...JSON.parse(files.written.get(state) ?? ''), wholeLists: undefined }));

    const ran = await run(files, {}, { ...WHOLE, calendar: { ...calendar(WHOLE.text), changes: [] } });

    expect(ran.shown).toContain('1 file of Calendar, copied before');
    expect(cardOf(files, 'Talk.msg')[1]).toContain('> Shall we meet?');
  });
});
