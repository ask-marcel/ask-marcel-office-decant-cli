import { describe, expect, it } from 'bun:test';
import { serializeChatsState, emptyChatsState } from '../domain/chat-state.ts';
import { err, ok } from '../domain/result.ts';
import type { StepError } from '../use-cases/ports/step-error.ts';
import type { FilesError } from '../use-cases/ports/files.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { MarcelCommand } from '../infra/drive-reader-marcel.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';
import { createWatchSources } from './watch-sources.ts';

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

describe('a wired update while Microsoft asks for waits of ten minutes', () => {
  const COUNT = 40;
  const NAMES = Array.from({ length: COUNT }, (_, at) => `Chat ${at}`);
  const throttled = err({ type: 'api_error' as const, status: 429, message: 'TooManyRequests', retryAfterSeconds: 600 });
  const list: MarcelCommand = {
    execute: async () =>
      ok({
        chats: NAMES.map((title) => ({ id: `19:${title}@thread.v2`, title, chatType: 'chat', members: [], lastMessage: { composeTime: '2026-09-08T09:00:00Z' } })),
        hasMoreData: false,
      }),
  };

  it('stops the chats after ten of them, names them as failed, keeps what is saved, and says each step', async () => {
    const state = serializeChatsState({ ...emptyChatsState(), follow: 'all' });
    const files = createFilesFake({ directories: { kb: ['Chats', 'Calendar', 'Mailbox'] }, texts: { 'kb/Chats/.sync-state.json': state } });
    const prompt = createPromptFake();
    const waited: number[] = [];
    let reads = 0;
    const history: MarcelCommand = {
      execute: async () => {
        reads += 1;
        return reads === 1
          ? ok({ messages: [{ id: 'm1', composetime: '2026-09-08T09:00:00Z', messagetype: 'Text', imdisplayname: 'Jane Doe', content: 'Hello' }], hasMore: false })
          : throttled;
      },
    };
    const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: '', machineTimezone: 'UTC' }), {
      files,
      prompt,
      logger: createLoggerFake(),
      mail: createMailReaderFake(),
      group: createGroupReaderFake(),
      calendar: createCalendarReaderFake(),
      clock: createClockFake('2026-09-09T08:00:00Z'),
      api: {
        graph: {},
        fs: {},
        sleep: async (ms) => {
          waited.push(ms);
        },
        commands: { 'get-current-user': { execute: async () => ok({ id: 'me' }) }, 'list-teams-chats-with-messages': list, 'list-teams-chat-history': history },
      },
    });

    await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false });

    expect(reads).toBe(11);
    expect(waited).toHaveLength(0);
    const lines = prompt.shown.filter((line) => /^(start|busy|stop|wait): .* chats/.test(line));
    expect(lines[1]).toMatch(/^busy: 2026-09-09T08:00:00Z chats, Microsoft asks for a wait of 60[01] s, too long for this run$/);
    expect([lines[0], lines[2]]).toEqual(['start: 2026-09-09T08:00:00Z chats', 'stop: 2026-09-09T08:00:00Z chats, Microsoft was busy or silent for too long']);
    expect(prompt.shown.join('\n')).toContain('the next run goes on from there');
    const saved = JSON.parse(files.written.get('kb/Chats/.sync-state.json') ?? '{}') as { readonly chats: Record<string, { readonly days: object }> };
    expect(Object.values(saved.chats).filter(({ days }) => Object.keys(days).length > 0)).toHaveLength(1);
  });
});
