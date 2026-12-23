import { describe, expect, it } from 'bun:test';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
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
import { readKeptConfig } from './kept-zone.ts';

const SETTINGS = 'kb/.sync-settings.json';
const RUN: RunSyncInput = { command: 'sync', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false };
const MAILBOX: RunSyncInput = { ...RUN, mailbox: true };

type Wired = { readonly deps: BuiltDeps; readonly prompt: PromptFake; readonly logger: LoggerFake };

// A computer in Berlin, on a knowledge base that holds `files`.
const wired = async (files: FilesFake, timezone = ''): Promise<Wired> => {
  const prompt = createPromptFake([]);
  const logger = createLoggerFake();
  const config = await readKeptConfig({ env: {}, interactive: false, timezone, machineTimezone: 'Europe/Berlin' }, files);
  const deps = buildDeps(config, {
    files,
    prompt,
    logger,
    clock: createClockFake(),
    reader: createDriveReaderFake(),
    mail: createMailReaderFake(),
    group: createGroupReaderFake(),
    todo: createTodoReaderFake(),
    team: createTeamReaderFake(),
    people: createPeopleReaderFake(),
    calendar: createCalendarReaderFake(),
    notebook: createNotebookReaderFake(),
    list: createListReaderFake(),
    plan: createPlanReaderFake(),
    chat: createChatReaderFake(),
  });
  return { deps, prompt, logger };
};

const holding = (timezone: string): FilesFake => createFilesFake({ directories: { kb: [] }, texts: { [SETTINGS]: `{ "since": "all"${timezone} }` } });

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
