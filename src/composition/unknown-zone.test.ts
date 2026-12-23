import { describe, expect, it } from 'bun:test';
import type { ChatMessage } from '../domain/chat-message.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import type { ChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createListReaderFake } from '../test-helpers/list-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createPeopleReaderFake } from '../test-helpers/people-reader-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { PromptFake } from '../test-helpers/prompt-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import { buildDeps } from './build-deps.ts';
import type { BuiltDeps } from './build-deps.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, EXIT_STOPPED, exitCodeOf } from './exit-code.ts';
import { readKeptConfig } from './kept-zone.ts';

const SETTINGS = 'kb/.sync-settings.json';
const CHATS_STATE = 'kb/Chats/.sync-state.json';
const RUN: RunSyncInput = { command: 'sync', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false };
const MAILBOX: RunSyncInput = { ...RUN, mailbox: true };
const CHATS: RunSyncInput = { ...RUN, chats: true };

// The folders as an update lists them. One with no state in it is no source.
const FOLDERS = { kb: ['Mailbox', 'Calendar', 'Chats', 'To Do'], 'kb/To Do': ['Tasks'] };
const TODO = { id: 'list-1', name: 'Tasks' };

const message = (sent: string): ChatMessage => ({ id: `chat-${sent}`, author: 'Jane Doe', sent, text: `said at ${sent}`, files: [], pictures: 0, webUrl: '' });
const FIRST = ['2026-12-20T18:00:00Z', '2026-12-21T02:00:00Z', '2026-12-21T18:00:00Z'];
const EVERY = [...FIRST, '2026-12-21T19:30:00Z', '2026-12-22T17:00:00Z'];

type Wired = { readonly deps: BuiltDeps; readonly prompt: PromptFake; readonly logger: LoggerFake; readonly chat: ChatReaderFake };

// A computer in Berlin, on a knowledge base that holds `files`.
const wired = async (files: FilesFake, timezone = '', sent: ReadonlyArray<string> = FIRST): Promise<Wired> => {
  const prompt = createPromptFake([]);
  const logger = createLoggerFake();
  const chat = createChatReaderFake({
    chats: [{ id: 'chat-1', kind: 'group', topic: 'Offsite', members: ['Jane Doe'], lastMessageAt: sent.at(-1) ?? '' }],
    messages: { 'chat-1': sent.map(message) },
  });
  const config = await readKeptConfig({ env: {}, interactive: false, timezone, machineTimezone: 'Europe/Berlin' }, files);
  const deps = buildDeps(config, {
    files,
    prompt,
    logger,
    clock: createClockFake(),
    reader: createDriveReaderFake(),
    mail: createMailReaderFake(),
    group: createGroupReaderFake(),
    todo: createTodoReaderFake({ lists: [TODO] }),
    team: createTeamReaderFake(),
    people: createPeopleReaderFake(),
    calendar: createCalendarReaderFake(),
    notebook: createNotebookReaderFake(),
    list: createListReaderFake(),
    plan: createPlanReaderFake(),
    chat,
  });
  return { deps, prompt, logger, chat };
};

const holding = (timezone: string): FilesFake => createFilesFake({ directories: FOLDERS, texts: { [SETTINGS]: `{ "since": "all"${timezone} }` } });

const warningsOf = (prompt: PromptFake): ReadonlyArray<string> => prompt.shown.filter((text) => text.startsWith('warning: '));

describe('settings that name a time zone this computer does not know', () => {
  const WRONG = ', "timezone": "Asia/Shangai"';
  const WARNING =
    'warning: the time zone "Asia/Shangai" in .sync-settings.json is not one that this computer knows, so this run counts its days in Europe/Berlin. To set another one, run once with --timezone, for example --timezone Asia/Shanghai.';

  it('are named with the zone the run uses instead, and the run goes on', async () => {
    const files = holding(WRONG);
    const { deps, prompt } = await wired(files);

    const ran = await deps.runSync(MAILBOX);

    expect(ran.ok).toBe(true);
    expect(prompt.shown[0]).toBe(WARNING);
    expect(warningsOf(prompt)).toHaveLength(1);
    expect(files.written.get(SETTINGS)).toContain('"timezone": "Europe/Berlin"');
  });

  it('are named by a dry run too, which leaves them as they are', async () => {
    const files = holding(WRONG);
    const { deps, prompt } = await wired(files);

    await deps.runSync({ ...MAILBOX, dryRun: true });

    expect(warningsOf(prompt)).toEqual([WARNING]);
    expect(files.written.get(SETTINGS)).toContain('Asia/Shangai');
  });

  it('are named by a dry run with the file they are in, when it still has its old name', async () => {
    const { deps, prompt } = await wired(createFilesFake({ texts: { 'kb/.decant.json': `{"since": "2026-12-01"${WRONG}}` } }));

    await deps.runSync({ ...MAILBOX, dryRun: true });

    expect(warningsOf(prompt)).toEqual([WARNING.replace('.sync-settings.json', '.decant.json')]);
  });

  it('are named by a prune', async () => {
    const { deps, prompt } = await wired(holding(WRONG));

    await deps.runPrune({ days: 30, dryRun: true, skip: [], keepFolders: [], keepList: new Set() });

    expect(warningsOf(prompt)).toEqual([WARNING]);
  });

  // The path of the note is the whole of what a `get` prints, so a caller can read it.
  it('are named on stderr by a get, never on stdout', async () => {
    const { deps, prompt, logger } = await wired(holding(WRONG));

    await deps.getOne({ target: { kind: 'mail', id: 'AAMk-1' }, maxBytes: 1000 });

    expect(prompt.shown).toStrictEqual([]);
    expect(logger.calls).toContainEqual({ level: 'error', event: 'zone.unknown', meta: { warning: WARNING } });
  });

  it('are named when the zone is no text at all, as it stands in the file', async () => {
    const { deps, prompt } = await wired(holding(', "timezone": 8'));

    await deps.runSync(MAILBOX);

    expect(warningsOf(prompt)[0]).toContain('the time zone 8 in .sync-settings.json');
  });

  it.each([
    ['no zone', '', ''],
    ['a zone that is known', ', "timezone": "Asia/Shanghai"', ''],
    ['the other name of a zone', ', "timezone": "Asia/Calcutta"', ''],
    ['a wrong zone, and the run was given one', WRONG, 'Asia/Shanghai'],
  ])('bring no warning with %s', async (_, kept, asked) => {
    const { deps, prompt, logger } = await wired(holding(kept), asked);

    await deps.runSync(MAILBOX);
    await deps.getOne({ target: { kind: 'mail', id: 'AAMk-1' }, maxBytes: 1000 });

    expect(warningsOf(prompt)).toStrictEqual([]);
    expect(logger.calls.filter((call) => call.event === 'zone.unknown')).toStrictEqual([]);
  });
});

describe('chats filed in a time zone this computer does not know', () => {
  const REASON =
    'this computer does not know the time zone the chats were filed in (Nowhere/Land), so no chat was read or filed. Run ask-marcel-office-sync on a computer that knows it, or install a newer version';
  const UPDATE: RunSyncInput = { ...RUN, command: 'update' };

  // A knowledge base that holds mail, a calendar, the chats and a task list, its chat state then given
  // `change`, as another system would have written it.
  const filed = async (change: (state: string) => string): Promise<FilesFake> => {
    const files = holding(', "timezone": "Asia/Shanghai"');
    const { deps } = await wired(files);
    await deps.runSync({ ...RUN, mailbox: true, calendar: true, chats: true });
    await deps.runSync({ ...RUN, todoListId: TODO.id });
    await files.writeText(CHATS_STATE, change(files.written.get(CHATS_STATE) ?? ''));
    return files;
  };
  const unknownZone = (state: string): string => state.replace('"zone": "Asia/Shanghai"', '"zone": "Nowhere/Land"');
  const unknownCut = (state: string): string =>
    state.replace('"days": {', '"cuts": [{ "zone": "Nowhere/Land", "from": "2026-12-20" }, { "zone": "Asia/Tokyo", "from": "2026-12-21" }],\n"days": {');
  const chatFiles = (files: FilesFake): ReadonlyArray<readonly [string, string]> => [...files.written].filter(([path]) => path.startsWith('kb/Chats/'));

  it.each([
    ['the zone they started in', unknownZone],
    ['a later change of the zone', unknownCut],
  ])('are not read, and nothing of them is written, with %s', async (_, change) => {
    const files = await filed(change);
    const before = chatFiles(files);
    const { deps, chat } = await wired(files, '', EVERY);

    await deps.runSync(UPDATE);

    expect(files.written.get(CHATS_STATE)).toContain('Nowhere/Land');
    expect(chatFiles(files)).toEqual(before);
    expect([...files.written.keys()].filter((path) => path.includes('_archive'))).toStrictEqual([]);
    expect(chat.calls).toStrictEqual([]);
  });

  it('are named as failed with the zone and the way out, and the other sources go on', async () => {
    const files = await filed(unknownZone);
    const { deps, prompt } = await wired(files);

    const ran = await deps.runSync(UPDATE);

    expect(exitCodeOf(ran)).toBe(EXIT_DONE_WITH_FAILURES);
    expect(ran.ok && ran.value.map((source) => [source.kind, source.summary.failed])).toEqual([
      ['mailbox', 0],
      ['calendar', 0],
      ['chats', 1],
      ['todo', 0],
    ]);
    expect(prompt.shown).toContain(`Chats: failed at chatsZone: ${REASON}`);
    expect(files.written.get('kb/_sync-report.md')).toContain('Nowhere/Land');
    const problems = [...files.written].filter(([path]) => path.endsWith('/problems.jsonl')).map(([, text]) => JSON.parse(text));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ source_kind: 'chats', list: 'failed', item: 'Chats', message: `failed at chatsZone: ${REASON}` });
  });

  it('stop a run that names them alone, also a dry run', async () => {
    const { deps, chat } = await wired(await filed(unknownZone));

    const ran = [await deps.runSync(CHATS), await deps.runSync({ ...CHATS, dryRun: true })];

    expect(ran.map(exitCodeOf)).toEqual([EXIT_STOPPED, EXIT_STOPPED]);
    expect(ran.map((one) => !one.ok && one.error.message)).toEqual([REASON, REASON]);
    expect(chat.calls).toStrictEqual([]);
  });

  it('go on in the next run on a system that knows the zone, with each message in one note', async () => {
    const files = await filed(unknownZone);
    await (await wired(files, '', EVERY)).deps.runSync(UPDATE);
    // The system that knows the zone finds it under the name that the state kept.
    await files.writeText(CHATS_STATE, (files.written.get(CHATS_STATE) ?? '').replace('Nowhere/Land', 'Asia/Shanghai'));

    const { deps } = await wired(files, '', EVERY);
    const ran = await deps.runSync(UPDATE);

    const notes = chatFiles(files).flatMap(([path, text]) => (path.endsWith('.md') ? [text] : []));
    expect(exitCodeOf(ran)).toBe(EXIT_DONE);
    expect(EVERY.map((sent) => notes.filter((text) => text.includes(`said at ${sent}`)).length)).toEqual(EVERY.map(() => 1));
  });
});
