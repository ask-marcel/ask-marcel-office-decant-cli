import { describe, expect, it } from 'bun:test';
import { emptyCalendarState, serializeCalendarState } from '../domain/calendar-state.ts';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import { emptyGroupState, serializeGroupState } from '../domain/group-state.ts';
import { ok } from '../domain/result.ts';
import { emptySiteState, serializeSiteState } from '../domain/site-state.ts';
import { emptyTeamState, serializeTeamState, withChannelCursor } from '../domain/team-state.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import type { SyncCalendarDeps } from './sync-calendar.ts';
import { createSyncChats } from './sync-chats.ts';
import { createSyncGroup } from './sync-group.ts';
import { createSyncSite } from './sync-site.ts';
import { createSyncTeam } from './sync-team.ts';

const since = '2026-11-20';
const NOW = '2026-12-03T09:00:00Z';
const MARK = { prunedBefore: '2026-11-25' };
const SITE = { id: 's1', name: 'Papers', webUrl: 'https://contoso.sharepoint.com/sites/papers' };
const GROUP = { id: 'g1', name: 'Crew', mail: 'crew@example.com' };
const INPUT = { dryRun: false, concurrency: 1, maxBytes: 1024, since };

const shared = (files: FilesFake): Pick<SyncCalendarDeps, 'files' | 'clock' | 'logger' | 'progress' | 'kbRoot' | 'timezone'> => ({
  files,
  clock: createClockFake(NOW),
  logger: createLoggerFake(),
  progress: createProgressFake(),
  kbRoot: 'kb',
  timezone: 'UTC',
});

type Case = { readonly source: string; readonly path: string; readonly state: string; readonly run: (files: FilesFake) => Promise<unknown> };

// Each source was read back to the kept day before the prune, and Microsoft has nothing new for it.
const CASES: ReadonlyArray<Case> = [
  {
    source: 'the calendar',
    path: 'kb/Calendar/.sync-state.json',
    state: serializeCalendarState({ ...emptyCalendarState(), ...MARK, since, deltaLink: 'first' }),
    run: async (files) => createSyncCalendar({ ...shared(files), reader: createCalendarReaderFake({ deltaLink: 'next' }) })(INPUT),
  },
  {
    source: 'a group inbox',
    path: 'kb/Group inboxes/Crew/.sync-state.json',
    state: serializeGroupState({ ...emptyGroupState(GROUP.id, GROUP.name), ...MARK, since }),
    run: async (files) =>
      createSyncGroup({
        ...shared(files),
        reader: createGroupReaderFake({ threads: { g1: [] } }),
        renderThreadFor: () => async () => ok({ kind: 'empty' }),
      })({ ...INPUT, group: GROUP }),
  },
  {
    source: 'the chats',
    path: 'kb/Chats/.sync-state.json',
    state: serializeChatsState({
      ...emptyChatsState(),
      ...MARK,
      follow: 'all',
      chats: { a: { name: 'Budget', folder: 'Budget', kind: 'group', lastMessageAt: NOW, since, days: {} } },
    }),
    run: async (files) => {
      const drive = createDriveReaderFake();
      const chat = { id: 'a', kind: 'group' as const, topic: 'Budget', members: [], lastMessageAt: NOW };
      const convertFile = createConvertFile({ ...shared(files), reader: drive });
      return createSyncChats({ ...shared(files), drive, convertFile, reader: createChatReaderFake({ chats: [chat] }) })({ ...INPUT, all: true });
    },
  },
  {
    source: 'a team',
    path: 'kb/Teams/Crew/.sync-state.json',
    state: serializeTeamState({ ...withChannelCursor(emptyTeamState('t1', 'Crew'), 'a', 'General', 'first', since), ...MARK }),
    run: async (files) =>
      createSyncTeam({ ...shared(files), reader: createTeamReaderFake({ posts: { a: [] }, deltaLinks: { a: 'next' } }) })({
        ...INPUT,
        team: { id: 't1', name: 'Crew' },
        channels: [{ id: 'a', name: 'General' }],
      }),
  },
  {
    source: 'a site',
    path: 'kb/SharePoint sites/Papers/.sync-state.json',
    state: serializeSiteState({
      ...emptySiteState(SITE),
      ...MARK,
      drives: { a: { name: 'Documents', deltaLink: 'first', since, pending: [], items: {}, retry: {}, folders: {} } },
    }),
    run: async (files) => {
      const reader = createDriveReaderFake({ pages: [{ items: [], skipped: 0, deltaLink: 'next' }] });
      const convertFile = createConvertFile({ ...shared(files), reader });
      return createSyncSite({ ...shared(files), reader, convertFile })({ ...INPUT, site: SITE, drives: [{ id: 'a', name: 'Documents' }] });
    },
  },
];

describe('an update with the same first day after a prune', () => {
  for (const { source, path, state, run } of CASES) {
    it(`keeps the mark of the prune in ${source}`, async () => {
      const files = createFilesFake({ texts: { [path]: state } });

      expect(await run(files)).toMatchObject({ ok: true });

      const after = JSON.parse(files.written.get(path) ?? '{}');
      expect(after).toMatchObject({ lastRun: NOW, ...MARK });
      expect(after).not.toHaveProperty('reachedBack');
    });
  }
});
