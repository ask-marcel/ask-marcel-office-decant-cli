import { describe, expect, it } from 'bun:test';
import { serializeChatsState, emptyChatsState } from '../domain/chat-state.ts';
import { err, ok } from '../domain/result.ts';
import type { StepError } from '../use-cases/ports/step-error.ts';
import type { FilesError } from '../use-cases/ports/files.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { ConvertBytes, MarcelCommand } from '../infra/drive-reader-marcel.ts';
import { createProgressBar } from '../infra/progress-bar.ts';
import { buildDeps } from './build-deps.ts';
import type { BuiltDeps } from './build-deps.ts';
import { readConfig } from './config.ts';
import { createWatchSources, silenceFor } from './watch-sources.ts';

type Step = { readonly step: string; readonly cause: string };

const watching = (
  stops: boolean,
  saved: ReturnType<typeof ok<undefined>> | { readonly ok: false; readonly error: FilesError }
): { readonly told: string[]; readonly watch: ReturnType<typeof createWatchSources> } => {
  const told: string[] = [];
  const watch = createWatchSources({
    waits: { source: async (_kind, work) => (stops ? undefined : work()) },
    states: { during: async (work) => ({ done: await work(), saved }) },
    started: (kind) => told.push(`start ${kind}`),
    stopped: () => told.push('stopped'),
  });
  return { told, watch };
};

describe('one source of a run, watched', () => {
  const DISK_FULL = err<FilesError>({ kind: 'write-failed', path: 'kb/Chats/.sync-state.json', message: 'disk full' });

  it('is said when it starts, and gives what its sync gave', async () => {
    const { told, watch } = watching(false, ok(undefined));
    const failure = err<StepError>({ step: 'listChats', cause: 'permanent', message: 'no' });

    expect(await watch('chats', async (input: number) => ok(input + 1))(1)).toEqual(ok(2));
    expect(await watch('chats', async () => failure)(1)).toEqual(failure);
    expect(told).toEqual(['start chats', 'start chats']);
  });

  it('is one that failed when it had to stop, or when its last save did not land', async () => {
    const stopped = watching(true, ok(undefined));
    const failed = async (watch: typeof stopped.watch): Promise<Step | undefined> => {
      const done = await watch('chats', async () => ok('read'))(1);
      return done.ok ? undefined : { step: done.error.step, cause: done.error.cause };
    };

    expect(await failed(stopped.watch)).toEqual({ step: 'waits', cause: 'throttled' });
    expect(stopped.told).toEqual(['start chats', 'stopped']);
    expect(await failed(watching(false, DISK_FULL).watch)).toEqual({ step: 'saveState', cause: 'write-failed' });
  });
});

describe('how long a source goes on with no good answer', () => {
  const silence = (interactive: boolean, timeout?: string): number =>
    silenceFor(readConfig({ env: { ASKMARCEL_BINARY_TIMEOUT_MS: timeout }, interactive, timezone: '', machineTimezone: 'UTC' })) / 60_000;

  it('is ten minutes, twenty when a person can sign in, and never less than one download may take', () => {
    expect([silence(false), silence(true)]).toEqual([10, 20]);
    expect([silence(false, '300000'), silence(false, '1800000'), silence(true, '1800000'), silence(false, 'soon')]).toEqual([10, 31, 31, 10]);
  });
});

type Wired = { readonly deps: BuiltDeps; readonly shown: ReadonlyArray<string>; readonly reads: () => number };

// Work that begins before Microsoft refuses anything, and ends when the test says so.
type Late = { readonly begin: () => Promise<void>; readonly begun: Promise<void>; readonly end: () => void };

const lateWork = (): Late => {
  let [started, end] = [(): void => {}, (): void => {}];
  const begun = new Promise<void>((resolve) => (started = resolve));
  const ended = new Promise<void>((resolve) => (end = resolve));
  return {
    begun,
    begin: async () => {
      started();
      await ended;
    },
    end: () => end(),
  };
};

const slowConverter = (late: Late): { readonly convert: ConvertBytes; readonly conversions: () => number } => {
  let conversions = 0;
  const convert: ConvertBytes = async () => {
    conversions += 1;
    await late.begin();
    return ok({ text: 'Hello' });
  };
  return { convert, conversions: () => conversions };
};

type Extra = { readonly content?: string; readonly messages?: number; readonly late?: Late; readonly progress?: ReturnType<typeof createProgressBar>; readonly screen?: string[] };

const NAMES = Array.from({ length: 12 }, (_, at) => `Chat ${at}`);
const LAST = '2026-09-08T09:00:00Z';
const HOUR = err({ type: 'api_error' as const, status: 429, message: 'TooManyRequests', retryAfterSeconds: 3600 });

// The wired program over chats with one message each. Microsoft gives the history of the first `gives` chats.
const wired = (files: FilesFake, gives: number, convert: ConvertBytes, { content = '<p>Hello</p>', messages = 1, late, progress, screen }: Extra = {}): Wired => {
  const asked = createPromptFake();
  const prompt = screen === undefined ? asked : { ...asked, show: (line: string) => screen.push(line) };
  let reads = 0;
  const list: MarcelCommand = {
    execute: async () =>
      ok({ chats: NAMES.map((title) => ({ id: `19:${title}@thread.v2`, title, chatType: 'chat', members: [], lastMessage: { composeTime: LAST } })), hasMoreData: false }),
  };
  const history: MarcelCommand = {
    execute: async () => {
      reads += 1;
      if (reads <= gives)
        return ok({
          messages: Array.from({ length: messages }, (_, at) => ({ id: `m${at}`, composetime: LAST, messagetype: 'RichText/Html', imdisplayname: 'Jane Doe', content })),
          hasMore: false,
        });
      await late?.begun;
      return HOUR;
    },
  };
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: '', machineTimezone: 'UTC' }), {
    files,
    prompt,
    ...(progress === undefined ? {} : { progress }),
    logger: createLoggerFake(),
    mail: createMailReaderFake(),
    group: createGroupReaderFake(),
    calendar: createCalendarReaderFake(),
    clock: createClockFake('2026-09-09T08:00:00Z'),
    child: { bytes: convert, path: async () => ok({ text: '' }) },
    api: {
      graph: {},
      fs: {},
      sleep: async () => {},
      commands: { 'get-current-user': { execute: async () => ok({ id: 'me' }) }, 'list-teams-chats-with-messages': list, 'list-teams-chat-history': history },
    },
  });
  return { deps, shown: asked.shown, reads: () => reads };
};

const followingAll = (): FilesFake =>
  createFilesFake({ directories: { kb: ['Chats', 'Calendar', 'Mailbox'] }, texts: { 'kb/Chats/.sync-state.json': serializeChatsState({ ...emptyChatsState(), follow: 'all' }) } });

const UPDATE = { command: 'update' as const, driveIds: [], maxBytes: 1000, dryRun: false };
const notesOf = (files: FilesFake): ReadonlyArray<string> => [...files.written.keys()].filter((path) => path.endsWith('2026-09-08.md'));

describe('a wired update while Microsoft asks for waits of an hour', () => {
  it('stops the chats after three of them, names them as failed, keeps what is saved, and says each step', async () => {
    const files = followingAll();
    const { deps, shown, reads } = wired(files, 1, async () => ok({ text: 'Hello' }));

    await deps.runSync({ ...UPDATE, concurrency: 1 });

    expect(reads()).toBe(4);
    const lines = shown.filter((line) => /^(start|busy|stop|wait): .* chats/.test(line));
    expect(lines[1]).toMatch(/^busy: 2026-09-09T08:00:00Z chats, Microsoft asks for a wait of 360[01] s, too long for this run$/);
    expect([lines[0], lines[2]]).toEqual(['start: 2026-09-09T08:00:00Z chats', 'stop: 2026-09-09T08:00:00Z chats, Microsoft was busy or silent for too long']);
    expect(shown.join('\n')).toContain('the next run goes on from there');
    expect(notesOf(files)).toHaveLength(1);
  });

  it('writes nothing of a conversion that ends after the stop, and the next run brings it', async () => {
    const files = followingAll();
    const late = lateWork();
    const { convert, conversions } = slowConverter(late);
    const { deps } = wired(files, 1, convert, { late });
    const prune = { days: 1, dryRun: false, skip: [], keepFolders: [], keepList: new Set<string>() };

    await deps.runSync({ ...UPDATE, concurrency: 4, prune });
    const before = new Map(files.written);
    late.end();
    await Bun.sleep(20);

    expect(conversions()).toBe(1);
    expect(notesOf(files)).toHaveLength(0);
    expect(new Map(files.written)).toEqual(before);

    await wired(files, 1000, convert).deps.runSync({ ...UPDATE, concurrency: 4 });
    expect(notesOf(files)).toHaveLength(NAMES.length);
  });

  it('waits for a note that it was writing at the stop, and writes nothing after it', async () => {
    const files = followingAll();
    const late = lateWork();
    const slow: FilesFake = {
      ...files,
      writeText: async (path, text) => {
        if (path.endsWith('2026-09-08.md')) await late.begin();
        return files.writeText(path, text);
      },
    };
    void late.begun.then(async () => Bun.sleep(100)).then(late.end);
    await wired(slow, 1, async () => ok({ text: 'Hello' }), { late }).deps.runSync({ ...UPDATE, concurrency: 4 });

    const before = new Map(files.written);
    expect(notesOf(files)).toHaveLength(1);
    await Bun.sleep(150);
    expect(new Map(files.written)).toEqual(before);
    expect([...before.keys()].filter((path) => path.endsWith('Chat 0/_index.md'))).toHaveLength(0);
  });

  it('starts no other conversion for a source that stopped', async () => {
    const late = lateWork();
    const { convert, conversions } = slowConverter(late);
    await wired(followingAll(), 1, convert, { late, messages: 40, content: `<p>${'Hello '.repeat(20_000)}</p>` }).deps.runSync({ ...UPDATE, concurrency: 4 });
    const before = conversions();
    late.end();
    await Bun.sleep(20);

    expect(before).toBe(1);
    expect(conversions()).toBe(1);
  });

  it('gives each of its lines a place above the progress bar', async () => {
    const screen: string[] = [];
    const progress = createProgressBar((text) => screen.push(text));
    await wired(followingAll(), 1, async () => ok({ text: 'Hello' }), { progress, screen }).deps.runSync({ ...UPDATE, concurrency: 1 });

    const at = screen.findIndex((text) => text.startsWith('busy: '));
    expect(screen[at - 1]).toEndWith('\r\x1b[J');
    expect(screen[at + 1]).toContain('Chats 1/12');
  });
});
