import { describe, expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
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

const FOLDERS = { Mailbox: 'kb/Mailbox', 'Leads (group inbox)': 'kb/Group inboxes/Leads', Chats: 'kb/Chats' } as const;
type Source = keyof typeof FOLDERS;
const SOURCES = Object.keys(FOLDERS) as ReadonlyArray<Source>;

const mailIn = (folder: string): string => `${folder}/files/Fwd/Offsite.eml`;
const filesIn = (folder: string): ReadonlyArray<string> => [mailIn(folder), `${mailIn(folder)}.md`];
const CARD = `---\noriginal: ./Offsite.eml\n---\n\nYes.\n\n${QUOTED}\n\nAsk Ben\n`;

const threadsIn = (folder: string): unknown => ({
  t1: { folder: 't', conversationIds: ['c1'], file: 'note.md', messageIds: ['m1'], lastMessage: WHEN, attachments: [], inlineImages: [], files: filesIn(folder) },
});
const DAY = { file: 'kb/Chats/Offsite/2026-09-07.md', hash: 'h', messages: 1, held: filesIn(FOLDERS.Chats) };

// The states that version 0.3.0 left, each with a saved mail that carried a mail.
const STATES: Readonly<Record<Source, unknown>> = {
  Mailbox: { version: 2, source: { kind: 'mailbox', id: 'me', name: 'Mailbox' }, threads: threadsIn(FOLDERS.Mailbox) },
  'Leads (group inbox)': { version: 1, source: { kind: 'group', id: 'g1', name: 'Leads' }, threads: threadsIn(FOLDERS['Leads (group inbox)']) },
  Chats: {
    ...{ version: 1, source: { kind: 'chats', id: 'chats', name: 'Chats' }, follow: 'all', zone: 'UTC' },
    chats: { c1: { name: 'Offsite', folder: 'Offsite', kind: 'group', lastMessageAt: '', days: { '2026-09-07': DAY } } },
  },
};

const LINE = '1 note in which somebody had written was written again. A copy of it, as it was, is in _archive/2026-09-10/.';

// The copy is there as it was, the new note has the words too, and the line is one time on the screen and in the report.
const holdsAll = (files: FilesFake, folder: string, shown: string): void => {
  const report = reportOf(files);
  expect(files.written.get(`kb/_archive/2026-09-10/${mailIn(folder).slice('kb/'.length)}.md`)).toBe(CARD);
  expect(files.written.get(`${mailIn(folder)}.md`)).toContain(`converted ${mailIn(folder)}\n\nAsk Ben\n`);
  expect(report).toContain('the sign-in ended');
  expect([shown, report].map((text) => text.split(LINE).length - 1)).toEqual([1, 1]);
};

describe('a source that Microsoft stops after a repair wrote a note again in which somebody had written', () => {
  for (const source of SOURCES) {
    it(`says that a copy was made, and where: ${source}`, async () => {
      const folder = FOLDERS[source];
      const files = createFilesFake({
        directories: { kb: [folder.split('/')[1] ?? ''], 'kb/Group inboxes': ['Leads'] },
        texts: { [`${folder}/.sync-state.json`]: JSON.stringify(STATES[source]), [mailIn(folder)]: 'raw', [`${mailIn(folder)}.md`]: CARD },
      });

      holdsAll(files, folder, await run(files, {}, { lapsed: true }));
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

    holdsAll(files, root, await run(files, {}, { drive: { failCursors: { c2: LAPSED } } }));
  });
});
