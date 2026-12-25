import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import { err, ok } from '../domain/result.ts';
import { UNREAD } from '../domain/retry-ledger.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import type { CalendarReaderSeed } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { Files } from '../use-cases/ports/files.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const LAPSED = { kind: 'auth', message: 'the sign-in ended' } as const;
const QUOTED = '[Quoted reply chain removed — pass --keep-quoted true to include it]';
const WHOLE = 'Yes.\n\n> Shall we meet?';
const WHEN = '2026-09-08T09:00:00Z';
const SITE = { id: 's1', name: 'Papers', webUrl: 'https://contoso.sharepoint.com/sites/papers' };
const LIBRARIES = [
  { id: 'd1', name: 'Documents' },
  { id: 'd2', name: 'Plans' },
];

type World = { readonly mail?: MailReaderSeed; readonly drive?: DriveReaderSeed; readonly calendar?: CalendarReaderSeed; readonly lapsed?: boolean; readonly day?: string };

// One run of the wired program, and what it shows on the screen.
const run = async (
  files: Pick<FilesFake, 'written'> & Files,
  over: Partial<RunSyncInput>,
  { mail = {}, drive = {}, calendar = {}, lapsed = false, day = '10' }: World = {}
): Promise<string> => {
  const prompt = createPromptFake([]);
  const stop = lapsed ? { failWith: LAPSED } : {};
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files,
    prompt,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake(`2026-09-${day}T10:00:00Z`),
    reader: createDriveReaderFake({ sites: [SITE], drives: LIBRARIES, ...drive }),
    mail: createMailReaderFake({ ...mail, ...stop }),
    group: createGroupReaderFake({ groups: [{ id: 'g1', name: 'Leads', mail: 'leads@example.com' }], ...(lapsed ? { failThreads: LAPSED } : {}) }),
    calendar: createCalendarReaderFake(calendar),
    runFolders: { appendText: async (path, text) => files.writeText(path, `${files.written.get(path) ?? ''}${text}`), removeFolder: async () => ok(undefined) },
    chat: createChatReaderFake(lapsed ? { failChats: LAPSED } : {}),
    api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
  });
  await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1_000_000, concurrency: 1, dryRun: false, ...over });
  return prompt.shown.join('\n');
};

const reportOf = (files: FilesFake): string => files.written.get('kb/_sync-report.md') ?? '';

const problemsOf = (files: FilesFake): string => [...files.written].flatMap(([path, text]) => (path.endsWith('/problems.jsonl') ? [text] : [])).join('');

const FOLDERS = { Mailbox: 'kb/Mailbox', 'Leads (group inbox)': 'kb/Group inboxes/Leads', Chats: 'kb/Chats' } as const;
type Source = keyof typeof FOLDERS;
const SOURCES = Object.keys(FOLDERS) as ReadonlyArray<Source>;

const mailIn = (folder: string): string => `${folder}/files/Fwd/Offsite.eml`;
const filesIn = (folder: string): ReadonlyArray<string> => [mailIn(folder), `${mailIn(folder)}.md`];
const CARD = `---\noriginal: ./Offsite.eml\n---\n\nYes.\n\n${QUOTED}\n`;
// A file that the pass over the pictures left, and that no report has yet.
const LEFT = { path: 'files/Costs.xlsx', reason: 'its pictures were left in the file' };
const NAMED = { picturesBrought: true, picturesToName: { skipped: [LEFT], givenUp: [] } };

const threadsIn = (folder: string): unknown => ({
  t1: { folder: 't', conversationIds: ['c1'], file: 'note.md', messageIds: ['m1'], lastMessage: WHEN, attachments: [], inlineImages: [], files: filesIn(folder) },
});
const DAY = { file: 'kb/Chats/Offsite/2026-09-07.md', hash: 'h', messages: 1, held: filesIn(FOLDERS.Chats) };

// The states that version 0.3.0 left, each with a saved mail that carried a mail.
const STATES: Readonly<Record<Source, unknown>> = {
  Mailbox: { version: 2, source: { kind: 'mailbox', id: 'me', name: 'Mailbox' }, threads: threadsIn(FOLDERS.Mailbox), ...NAMED },
  'Leads (group inbox)': { version: 1, source: { kind: 'group', id: 'g1', name: 'Leads' }, threads: threadsIn(FOLDERS['Leads (group inbox)']), ...NAMED },
  Chats: {
    ...{ version: 1, source: { kind: 'chats', id: 'chats', name: 'Chats' }, follow: 'all', zone: 'UTC', ...NAMED },
    chats: { c1: { name: 'Offsite', folder: 'Offsite', kind: 'group', lastMessageAt: '', days: { '2026-09-07': DAY } } },
  },
};

const copyOf = (source: Source, failWritesMatching?: string): FilesFake => {
  const folder = FOLDERS[source];
  return createFilesFake({
    directories: { kb: [folder.split('/')[1] ?? ''], 'kb/Group inboxes': ['Leads'] },
    texts: { [`${folder}/.sync-state.json`]: JSON.stringify(STATES[source]), [mailIn(folder)]: 'raw', [`${mailIn(folder)}.md`]: CARD },
    ...(failWritesMatching === undefined ? {} : { failWritesMatching }),
  });
};

describe('a source that Microsoft stops after its older files were made whole from the disk', () => {
  for (const source of SOURCES) {
    it(`says on the screen how many files of ${source} they were, which no later run does`, async () => {
      const files = copyOf(source);

      expect(await run(files, {}, { lapsed: true })).toContain(`1 file of ${source}, copied before, lacked a part of its text or could not be read well. It was read again.`);
      expect(await run(files, {}, { day: '11' })).not.toContain('copied before');
    });

    it(`names in the report what the passes over the disk left in ${source}`, async () => {
      const files = copyOf(source, `${mailIn(FOLDERS[source])}.md`);
      await run(files, {}, { lapsed: true });

      expect(reportOf(files)).toContain(`${LEFT.path}: ${LEFT.reason}`);
      expect(reportOf(files)).toContain(`${mailIn(FOLDERS[source]).slice('kb/'.length)}.md: its note could not be repaired: `);
      expect(reportOf(files)).toContain(source);
      expect(problemsOf(files).split('its note could not be repaired: ')).toHaveLength(2);
    });
  }

  it('says it for the first library of a site when the second one stops', async () => {
    const root = 'kb/SharePoint sites/Papers';
    const known = (name: string, cursor: string, items: unknown): unknown => ({ name, deltaLink: cursor, pending: [], items, retry: {}, folders: {} });
    const drives = { d1: known('Documents', 'c1', { i1: { path: 'Fwd.eml', cTag: 'v1', outputs: filesIn(root) } }), d2: known('Plans', 'c2', {}) };
    const files = createFilesFake({
      directories: { kb: ['SharePoint sites'], 'kb/SharePoint sites': ['Papers'] },
      texts: {
        [`${root}/.sync-state.json`]: JSON.stringify({ version: 1, source: { kind: 'site', ...SITE }, lastRun: '', drives }),
        [mailIn(root)]: 'raw',
        [`${mailIn(root)}.md`]: CARD,
      },
    });

    expect(await run(files, {}, { drive: { failCursors: { c2: LAPSED } } })).toContain('1 file of Papers, copied before');
  });
});

describe('a site that stops at its second library', () => {
  const ROOT = 'kb/SharePoint sites/Papers';
  const STATE = `${ROOT}/.sync-state.json`;
  const DENIED = { kind: 'permanent', status: 403, message: 'accessDenied' } as const;
  const copy = (first: unknown): FilesFake =>
    createFilesFake({
      directories: { kb: ['SharePoint sites'], 'kb/SharePoint sites': ['Papers'] },
      texts: {
        [STATE]: JSON.stringify({
          ...{ version: 1, source: { kind: 'site', ...SITE }, lastRun: '' },
          drives: { d1: first, d2: { name: 'Plans', deltaLink: 'c2', pending: [], items: {}, retry: {}, folders: {} } },
        }),
        [mailIn(ROOT)]: 'raw',
        [`${mailIn(ROOT)}.md`]: CARD,
      },
    });
  const library = { name: 'Documents', deltaLink: 'c1', pending: [], items: { i1: { path: 'Fwd.eml', cTag: 'v1', outputs: filesIn(ROOT) } }, retry: {}, folders: {} };
  // Two reads by id were refused before: the one of this run is the last.
  const unplaced = { i1: { attempts: 2, version: UNREAD, name: 'Moved.eml', reason: 'permanent: accessDenied', asked: '2026-09-09' } };
  const refusing = (files: FilesFake, refused: (path: string) => boolean): FilesFake => ({
    ...files,
    writeText: async (path, text) => (refused(path) ? err({ kind: 'write-failed', path, message: 'EIO' }) : files.writeText(path, text)),
  });

  it('names a document of the first one that is refused for the last time, in the file and in the report', async () => {
    const files = copy({ ...library, unplaced });
    await run(files, {}, { drive: { failItemReads: { i1: DENIED }, failCursors: { c2: LAPSED } } });

    expect(problemsOf(files)).toContain('"list":"given-up","place":null,"day":null,"item":"Moved.eml"');
    expect(reportOf(files)).toContain('Moved.eml');
  });

  it('has the row of that document before its state is saved, and names it when the first one stops in its own queue', async () => {
    const files = copy({ ...library, unplaced });
    const changed: DriveItem = { id: 'i9', name: 'New.txt', kind: 'file', size: 10, path: 'New.txt', lastModified: WHEN, cTag: 'v1', webUrl: '' };
    const rows: string[] = [];
    const disk = refusing(files, (path) => {
      if (path === STATE) rows.push(problemsOf(files));
      return path === STATE && rows.length > 1;
    });
    await run(disk, {}, { drive: { pages: [{ items: [changed], skipped: 0, deltaLink: 'c1' }], failItemReads: { i1: DENIED } } });

    expect(rows[0]).toContain('Moved.eml');
    expect(reportOf(files)).toContain('EIO');
    expect(reportOf(files)).toContain('Moved.eml');
  });

  it('names a note of the first one that the disk refused to repair', async () => {
    const files = copy(library);
    await run(
      refusing(files, (path) => path === `${mailIn(ROOT)}.md`),
      {},
      { drive: { failCursors: { c2: LAPSED } } }
    );

    expect(reportOf(files)).toContain('its note could not be repaired: ');
    expect(problemsOf(files).split('its note could not be repaired: ')).toHaveLength(2);
  });

  it('names what the first one could not get when the second one stops in its own queue', async () => {
    const files = copy({ ...library, unplaced });
    const changed: DriveItem = { id: 'i9', name: 'New.txt', kind: 'file', size: 10, path: 'New.txt', lastModified: WHEN, cTag: 'v1', webUrl: '' };
    // The disk takes no state once the document of the second library is written.
    const disk = refusing(files, (path) => path === STATE && [...files.written.keys()].some((one) => one.includes('/Plans/New.txt')));
    const pages = [
      { items: [], skipped: 0, deltaLink: 'c1' },
      { items: [changed], skipped: 0, deltaLink: 'c2' },
    ];
    await run(disk, {}, { drive: { pages, failItemReads: { i1: DENIED } } });

    expect(reportOf(files)).toContain('EIO');
    expect(reportOf(files)).toContain('Moved.eml');
  });

  it('names the first one in the report when Microsoft did not list it', async () => {
    const files = copy(library);
    await run(files, {}, { drive: { failCursors: { c1: DENIED, c2: LAPSED } } });

    expect(reportOf(files)).toContain('Documents: its documents could not be listed: accessDenied');
  });
});

describe('a source that stops after it read some of its older files again', () => {
  const message = (id: string, conversationId: string): NonNullable<MailReaderSeed['conversations']>[string][number] => ({
    ...{ id, conversationId, subject: `Offsite ${id}`, received: WHEN, hasAttachments: true, from: { name: 'Jane Doe', address: 'jane@example.com' }, to: [], isDeleted: false },
  });
  const THREADS = { c1: [message('m1', 'c1')], c2: [message('m2', 'c2')] };
  const carried = (id: string): NonNullable<MailReaderSeed['attachments']>[string] => [{ id, name: `Talk ${id}.msg`, contentType: '', size: 10, isInline: false }];
  const mailbox = (text: string, first: boolean): MailReaderSeed => ({
    folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 2 }],
    pages: first ? [{ messages: [...THREADS.c1, ...THREADS.c2], skipped: 0, deltaLink: 'cursor' }] : [],
    conversations: THREADS,
    attachments: { m1: carried('a1'), m2: carried('a2') },
    attachmentTexts: { a1: text, a2: text },
  });
  const forget = (files: FilesFake, state: string, mark: string): void => {
    files.written.set(state, JSON.stringify({ ...JSON.parse(files.written.get(state) ?? ''), [mark]: undefined }));
  };

  it('counts the mail thread that was done before the stop', async () => {
    const files = createFilesFake({ directories: { kb: ['Mailbox'] } });
    await run(files, { command: 'sync', mailbox: true }, { mail: mailbox(`Yes.\n\n${QUOTED}`, true) });
    forget(files, 'kb/Mailbox/.sync-state.json', 'cutAsked');

    const shown = await run(files, {}, { mail: { ...mailbox(WHOLE, false), failMessages: { m2: LAPSED } } });

    expect(shown).toContain('1 file of Mailbox, copied before');
  });

  it('counts the documents of a library that were done before the stop', async () => {
    const item = (id: string): DriveItem => ({ id, name: `${id}.msg`, kind: 'file', size: 10, path: `${id}.msg`, lastModified: WHEN, cTag: 'v1', webUrl: '' });
    const items = { i1: item('i1'), i2: item('i2') };
    const files = createFilesFake({ directories: { kb: ['SharePoint sites'], 'kb/SharePoint sites': ['Papers'] } });
    const cut = `Yes.\n\n${QUOTED}`;
    await run(
      files,
      { command: 'sync', siteId: 's1', driveIds: ['d1'] },
      { drive: { pages: [{ items: Object.values(items), skipped: 0, deltaLink: 'c1' }], markdown: { i1: cut, i2: cut } } }
    );
    const state = 'kb/SharePoint sites/Papers/.sync-state.json';
    const held = JSON.parse(files.written.get(state) ?? '');
    files.written.set(state, JSON.stringify({ ...held, drives: { d1: { ...held.drives.d1, lacking: undefined } } }));

    // The disk takes no state once the note of the second document is whole.
    const writeText: Files['writeText'] = async (path, text) =>
      path === state && (files.written.get('kb/SharePoint sites/Papers/Documents/i2.msg.md') ?? '').includes('> Shall we meet?')
        ? err({ kind: 'write-failed', path, message: 'EIO' })
        : files.writeText(path, text);
    const shown = await run({ ...files, writeText }, {}, { drive: { items, markdown: { i1: WHOLE, i2: WHOLE } } });

    expect(shown).toContain('1 file of Papers, copied before');
  });

  it('counts the files of the meetings that were done before the stop', async () => {
    const meeting = (id: string): NonNullable<CalendarReaderSeed['events']>[string] => ({
      ...{ id, subject: `Offsite ${id}`, kind: 'singleInstance', start: '2026-09-12T07:00:00Z', end: '2026-09-12T08:00:00Z', allDay: false, cancelled: false },
      ...{ organizer: undefined, attendees: [], location: '', joinUrl: '', webLink: '', recurrence: '', response: 'accepted', categories: [] },
      ...{ hasAttachments: true, lastModified: '2026-09-01T07:00:00Z', body: '' },
    });
    const calendar = (text: string): CalendarReaderSeed => ({
      deltaLink: 'cursor',
      events: { e1: meeting('e1'), e2: meeting('e2') },
      attachments: { e1: [{ id: 'a1', name: 'Talk.msg', contentType: '', size: 10 }], e2: [{ id: 'a2', name: 'Talk.msg', contentType: '', size: 10 }] },
      markdown: { a1: text, a2: text },
    });
    const changes = ['e1', 'e2'].map((id) => ({ id, removed: false }));
    const files = createFilesFake({ directories: { kb: ['Calendar'] } });
    await run(files, { command: 'sync', calendar: true }, { calendar: { ...calendar(`Yes.\n\n${QUOTED}`), changes } });
    const state = 'kb/Calendar/.sync-state.json';
    forget(files, state, 'wholeLists');
    // The disk takes no state once the file of the first meeting is whole.
    const isWhole = (): boolean => [...files.written.values()].some((text) => text.includes('> Shall we meet?'));
    const writeText: Files['writeText'] = async (path, text) => (path === state && isWhole() ? err({ kind: 'write-failed', path, message: 'EIO' }) : files.writeText(path, text));

    const shown = await run({ ...files, writeText }, {}, { calendar: calendar(WHOLE) });

    expect(shown).toContain('1 file of Calendar, copied before');
  });
});

describe('a library that stops after it wrote a note without a large table and could not write another', () => {
  it('names both with what to do in the report', async () => {
    const item = (id: string, name: string): DriveItem => ({ id, name, kind: 'file', size: 10, path: name, lastModified: WHEN, cTag: 'v1', webUrl: '' });
    const items = [item('i1', 'Stock.csv'), item('i2', 'Plan.txt'), item('i3', 'Last.txt')];
    const files = createFilesFake();
    // The disk takes no state once it refused the second note.
    let tried = false;
    const writeText: Files['writeText'] = async (path, text) => {
      tried ||= path.includes('Plan.txt');
      if (path.includes('Plan.txt')) return err({ kind: 'write-failed', path, message: 'EBUSY: resource busy or locked' });
      return tried && path.endsWith('/.sync-state.json') ? err({ kind: 'write-failed', path, message: 'EIO' }) : files.writeText(path, text);
    };
    const large = '_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._';

    await run(
      { ...files, writeText },
      { command: 'sync', siteId: 's1', driveIds: ['d1'] },
      { drive: { pages: [{ items, skipped: 0, deltaLink: 'c1' }], markdown: { i1: large } } }
    );

    expect(reportOf(files)).toMatch(/Stock\.csv, .*: its note was written without it, since it is too large: open the file itself to read it/);
    expect(reportOf(files)).toContain('EIO');
    expect(problemsOf(files)).toContain('The file is probably open in another program');
    expect(reportOf(files)).toMatch(/Plan\.txt: .*EBUSY.*The file is probably open in another program/);
  });
});
