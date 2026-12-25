import { emptyCalendarState, serializeCalendarState } from '../domain/calendar-state.ts';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import { emptyGroupState, serializeGroupState } from '../domain/group-state.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { emptySiteState, serializeSiteState } from '../domain/site-state.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { emptyTeamState, serializeTeamState, withChannelCursor } from '../domain/team-state.ts';
import { createCalendarReaderFake } from './calendar-reader-fake.ts';
import { createChatReaderFake } from './chat-reader-fake.ts';
import { createClockFake } from './clock-fake.ts';
import { createDriveReaderFake } from './drive-reader-fake.ts';
import type { FilesFake } from './files-fake.ts';
import { createGroupReaderFake } from './group-reader-fake.ts';
import { createLoggerFake } from './logger-fake.ts';
import { createMailReaderFake } from './mail-reader-fake.ts';
import { createProgressFake } from './progress-fake.ts';
import { createTeamReaderFake } from './team-reader-fake.ts';
import { createConvertFile } from '../use-cases/convert-file.ts';
import { createSyncCalendar } from '../use-cases/sync-calendar.ts';
import type { SyncCalendarDeps } from '../use-cases/sync-calendar.ts';
import { createSyncChats } from '../use-cases/sync-chats.ts';
import { createSyncGroup } from '../use-cases/sync-group.ts';
import { createSyncMailbox } from '../use-cases/sync-mailbox.ts';
import { createSyncSite } from '../use-cases/sync-site.ts';
import { createSyncTeam } from '../use-cases/sync-team.ts';

export const READ_BACK_TO = '2026-11-20';
export const NOW = '2026-12-03T09:00:00Z';
const since = READ_BACK_TO;
const SITE = { id: 's1', name: 'Papers', webUrl: 'https://contoso.sharepoint.com/sites/papers' };
const GROUP = { id: 'g1', name: 'Crew', mail: 'crew@example.com' };
const INPUT = { dryRun: false, concurrency: 1, maxBytes: 1024 };

const shared = (files: FilesFake): Pick<SyncCalendarDeps, 'files' | 'clock' | 'logger' | 'progress' | 'kbRoot' | 'timezone'> => ({
  files,
  clock: createClockFake(NOW),
  logger: createLoggerFake(),
  progress: createProgressFake(),
  kbRoot: 'kb',
  timezone: 'UTC',
});

// What Microsoft does with the first request of a source: it answers, it refuses, or the run is killed there.
export type First = 'answers' | 'refuses' | 'killed';

const REFUSED = { kind: 'permanent' as const, status: 429, message: 'too many requests' };

const asked = async <T, E>(first: First, real: () => Promise<Result<T, E>>): Promise<Result<T, E | typeof REFUSED>> => {
  if (first === 'killed') throw new Error('killed');
  return first === 'refuses' ? err(REFUSED) : real();
};

export type ReadBackSource = {
  readonly source: string;
  // How the list of synced sources names it, for a source that the prune finds there.
  readonly synced?: Pick<SyncedSource, 'kind' | 'id' | 'name' | 'webUrl'>;
  readonly path: string;
  readonly state: string;
  readonly run: (files: FilesFake, since: string, first?: First) => Promise<unknown>;
};

// Each source that a prune marks and a first day narrows, read back to one day. Microsoft has nothing new for it.
export const READ_BACK_SOURCES: ReadonlyArray<ReadBackSource> = [
  {
    source: 'the mailbox',
    path: 'kb/Mailbox/.sync-state.json',
    state: serializeMailboxState({ ...emptyMailboxState(), since }),
    run: async (files, day, first = 'answers') => {
      const fake = createMailReaderFake({ folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 0 }], pages: [{ messages: [], skipped: 0, deltaLink: 'next' }] });
      const reader = { ...fake, listFolders: async () => asked(first, fake.listFolders) };
      return createSyncMailbox({ ...shared(files), reader, renderThread: async () => ok({ kind: 'empty' }) })({ ...INPUT, since: day });
    },
  },
  {
    source: 'the calendar',
    path: 'kb/Calendar/.sync-state.json',
    state: serializeCalendarState({ ...emptyCalendarState(), since, deltaLink: 'first' }),
    run: async (files, day, first = 'answers') => {
      const fake = createCalendarReaderFake({ deltaLink: 'next' });
      const reader = { ...fake, eventsDelta: async (cursor: string | undefined) => asked(first, async () => fake.eventsDelta(cursor)) };
      return createSyncCalendar({ ...shared(files), reader })({ ...INPUT, since: day });
    },
  },
  {
    source: 'a group inbox',
    synced: { kind: 'group', id: GROUP.id, name: GROUP.name },
    path: 'kb/Group inboxes/Crew/.sync-state.json',
    state: serializeGroupState({ ...emptyGroupState(GROUP.id, GROUP.name), since }),
    run: async (files, day, first = 'answers') => {
      const fake = createGroupReaderFake({ threads: { g1: [] } });
      const reader = { ...fake, threads: async (id: string) => asked(first, async () => fake.threads(id)) };
      return createSyncGroup({ ...shared(files), reader, renderThreadFor: () => async () => ok({ kind: 'empty' }) })({ ...INPUT, since: day, group: GROUP });
    },
  },
  {
    source: 'the chats',
    path: 'kb/Chats/.sync-state.json',
    state: serializeChatsState({
      ...emptyChatsState(),
      follow: 'all',
      chats: { a: { name: 'Budget', folder: 'Budget', kind: 'group', lastMessageAt: NOW, since, days: {} } },
    }),
    run: async (files, day, first = 'answers') => {
      const drive = createDriveReaderFake();
      const chat = { id: 'a', kind: 'group' as const, topic: 'Budget', members: [], lastMessageAt: NOW };
      const convertFile = createConvertFile({ ...shared(files), reader: drive });
      const fake = createChatReaderFake({ chats: [chat] });
      const reader = { ...fake, listChats: async () => asked(first, fake.listChats) };
      return createSyncChats({ ...shared(files), drive, convertFile, reader })({ ...INPUT, since: day, all: true });
    },
  },
  {
    source: 'a team',
    synced: { kind: 'team', id: 't1', name: 'Crew' },
    path: 'kb/Teams/Crew/.sync-state.json',
    state: serializeTeamState(withChannelCursor(emptyTeamState('t1', 'Crew'), 'a', 'General', 'first', since)),
    run: async (files, day, first = 'answers') => {
      const fake = createTeamReaderFake({ posts: { a: [] }, deltaLinks: { a: 'next' } });
      const reader: typeof fake = { ...fake, postsDelta: async (...ask) => asked(first, async () => fake.postsDelta(...ask)) };
      return createSyncTeam({ ...shared(files), reader })({ ...INPUT, since: day, team: { id: 't1', name: 'Crew' }, channels: [{ id: 'a', name: 'General' }] });
    },
  },
  {
    source: 'a site',
    synced: { kind: 'site', ...SITE },
    path: 'kb/SharePoint sites/Papers/.sync-state.json',
    state: serializeSiteState({
      ...emptySiteState(SITE),
      drives: { a: { name: 'Documents', deltaLink: 'first', since, pending: [], items: {}, retry: {}, folders: {} } },
    }),
    run: async (files, day, first = 'answers') => {
      const fake = createDriveReaderFake({ pages: [{ items: [], skipped: 0, deltaLink: 'next' }] });
      const reader: typeof fake = {
        ...fake,
        delta: async (ref) => asked(first, async () => fake.delta(ref)),
        deltaFrom: async (cursor) => asked(first, async () => fake.deltaFrom(cursor)),
      };
      const convertFile = createConvertFile({ ...shared(files), reader });
      return createSyncSite({ ...shared(files), reader, convertFile })({ ...INPUT, since: day, site: SITE, drives: [{ id: 'a', name: 'Documents' }] });
    },
  },
];
