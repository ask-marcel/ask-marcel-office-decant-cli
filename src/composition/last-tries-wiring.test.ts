import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { MarcelCommand } from '../infra/drive-reader-marcel.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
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
import type { DepOverrides } from './build-deps.ts';
import { readConfig } from './config.ts';

const LONG_BEFORE = '2026-01-01';
const CHANGED = '2025-12-30T09:00:00Z';
const TEAM_ROOT = 'kb/Teams/Leads';

const documentOf = (id: string): object => ({
  attempts: 3,
  reason: 'transient: timeout',
  asked: LONG_BEFORE,
  item: { id, name: `${id}.pdf`, kind: 'file', size: 10, path: `${id}.pdf`, lastModified: CHANGED, cTag: 'c', webUrl: '' },
});

const SITE = {
  version: 1,
  source: { kind: 'site', id: 's1', name: 'Contoso', webUrl: 'https://x' },
  lastRun: '',
  drives: { d1: { name: 'Documents', deltaLink: 'cursor', items: {}, retry: { a: documentOf('a'), b: documentOf('b'), c: documentOf('c'), d: documentOf('d') } } },
};
const TEAM = {
  version: 1,
  source: { kind: 'team', id: 'team', name: 'Leads' },
  lastRun: '',
  channels: { c1: { name: 'General', posts: {} } },
  retry: { p1: { attempts: 3, version: CHANGED, name: 'General/Launch', reason: 'busy', asked: LONG_BEFORE, place: 'c1' } },
};
const CALENDAR = {
  version: 1,
  source: { kind: 'calendar', id: 'calendar', name: 'Calendar' },
  lastRun: '',
  events: {},
  deltaLink: 'cursor',
  retry: Object.fromEntries(['a', 'b', 'c', 'd'].map((id) => [id, { attempts: 3, version: 'unread', name: id, reason: 'busy', asked: LONG_BEFORE }])),
};

const parts = (texts: Readonly<Record<string, object>>, directories: Readonly<Record<string, ReadonlyArray<string>>>): DepOverrides => ({
  files: createFilesFake({ directories, texts: Object.fromEntries(Object.entries(texts).map(([path, state]) => [path, JSON.stringify(state)])) }),
  logger: createLoggerFake(),
  mail: createMailReaderFake(),
  group: createGroupReaderFake(),
  todo: createTodoReaderFake(),
  people: createPeopleReaderFake(),
  chat: createChatReaderFake(),
  notebook: createNotebookReaderFake(),
  list: createListReaderFake(),
  plan: createPlanReaderFake(),
  prompt: createPromptFake(),
  clock: createClockFake(),
});

const CONFIG = readConfig({ env: {}, interactive: false, timezone: '', machineTimezone: 'UTC' });
const UPDATE = { command: 'update' as const, driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false };

describe('the wired run, when Microsoft is busy', () => {
  it('asks for three items out of tries without a wait, and leaves the rest', async () => {
    const waits: number[] = [];
    const asked: string[] = [];
    const answered = (value: unknown): MarcelCommand => ({ execute: async () => ok(value) });
    const deps = buildDeps(CONFIG, {
      ...parts({ 'kb/Calendar/.sync-state.json': CALENDAR }, { kb: ['Calendar'] }),
      reader: createDriveReaderFake(),
      team: createTeamReaderFake(),
      api: {
        graph: {},
        fs: {},
        sleep: async (ms) => {
          waits.push(ms);
        },
        commands: {
          'next-page': answered({ value: [] }),
          'list-calendar-view': answered({ value: [] }),
          'get-calendar-event': {
            execute: async (_graph, params) => {
              asked.push(params['eventId'] ?? '');
              return err({ type: 'api_error', status: 429, message: 'TooManyRequests' });
            },
          },
        },
      },
    });

    await deps.runSync(UPDATE);

    expect(asked).toEqual(['a', 'b', 'c']);
    expect(waits).toStrictEqual([]);
  });

  it('counts the refusals of all sources together', async () => {
    const team = createTeamReaderFake({ postsFrom: { cursor: [] } });
    const converted: string[] = [];
    const fake = createDriveReaderFake({ pages: [{ items: [], skipped: 0, deltaLink: 'cursor' }] });
    const reader: typeof fake = {
      ...fake,
      markdown: async (ref) => {
        converted.push(ref.itemId);
        return err({ kind: 'transient', message: 'timeout' });
      },
    };
    const deps = buildDeps(CONFIG, {
      ...parts(
        {
          'kb/SharePoint sites/Contoso/.sync-state.json': SITE,
          [`${TEAM_ROOT}/.sync-state.json`]: { ...TEAM, channels: { c1: { name: 'General', deltaLink: 'cursor', replies: true, posts: {} } } },
        },
        { kb: ['SharePoint sites', 'Teams'], 'kb/SharePoint sites': ['Contoso'], 'kb/Teams': ['Leads'] }
      ),
      reader,
      team,
      calendar: createCalendarReaderFake(),
    });

    await deps.runSync(UPDATE);

    expect(converted).toEqual(['a', 'b', 'c']);
    expect(team.calls).toEqual(['postsDelta:c1:cursor']);
  });
});
