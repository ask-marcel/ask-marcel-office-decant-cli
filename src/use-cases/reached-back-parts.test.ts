import { describe, expect, it } from 'bun:test';
import type { ChannelPost } from '../domain/channel-post.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import type { Chat } from '../domain/chat.ts';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import { err } from '../domain/result.ts';
import { emptySiteState, serializeSiteState } from '../domain/site-state.ts';
import type { SiteState } from '../domain/site-state.ts';
import { emptyTeamState, serializeTeamState, withChannelCursor } from '../domain/team-state.ts';
import type { TeamState } from '../domain/team-state.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { pruneCopy } from '../test-helpers/pruned-copy.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import type { ConvertFileDeps } from './convert-file.ts';
import { createConvertFile } from './convert-file.ts';
import { createSyncChats } from './sync-chats.ts';
import { createSyncSite } from './sync-site.ts';
import { createSyncTeam } from './sync-team.ts';

// A person gave an earlier day once, and each update keeps it. One part of the source is never read back to it:
// Microsoft refuses it, or no list names it any more.
const EARLIER = '2026-08-01';
const FIRST = '2026-11-20';
const OLD = '2026-09-01T09:00:00Z';
const NEW = '2026-12-02T09:00:00Z';
const REFUSED = { kind: 'permanent' as const, status: 403, message: 'accessDenied' };

const shared = (files: FilesFake): Omit<ConvertFileDeps, 'reader'> & { readonly kbRoot: string; readonly timezone: string } => ({
  files,
  clock: createClockFake('2026-12-03T09:00:00Z'),
  logger: createLoggerFake(),
  progress: createProgressFake(),
  kbRoot: 'kb',
  timezone: 'UTC',
});

// The state on the disk, and the same state after its cursors were lost.
const stateOf = <S>(files: FilesFake, path: string): S => JSON.parse(files.written.get(path) ?? '{}');
const loseCursors = (files: FilesFake, path: string): void => {
  files.written.set(path, (files.written.get(path) ?? '').replaceAll('"deltaLink"', '"lost"'));
};

const CHATS = 'kb/Chats/.sync-state.json';
const message = (id: string, sent: string): ChatMessage => ({ id, author: 'Jane', sent, text: id, files: [], pictures: 0, webUrl: '', mine: false });

const syncChats = async (files: FilesFake, messages: ReadonlyArray<ChatMessage>): Promise<ReadonlyArray<string>> => {
  const chat: Chat = { id: 'a', kind: 'group', topic: 'Budget', members: [], lastMessageAt: messages.at(-1)?.sent ?? '' };
  const deps = shared(files);
  const drive = createDriveReaderFake();
  const run = createSyncChats({
    ...deps,
    drive,
    reader: createChatReaderFake({ chats: [chat], messages: { a: messages } }),
    convertFile: createConvertFile({ ...deps, reader: drive }),
  });
  await run({ dryRun: false, concurrency: 1, maxBytes: 1024, all: true, since: EARLIER });
  return Object.keys(stateOf<ChatsState>(files, CHATS).chats['a']?.days ?? {});
};

const TEAM = 'kb/Teams/Crew/.sync-state.json';
const post = (id: string, lastModified: string): ChannelPost => ({ id, subject: id, author: 'Jane', created: OLD, lastModified, deleted: false, webUrl: '', preview: '' });

const syncTeam = async (files: FilesFake): Promise<ReadonlyArray<string>> => {
  const team = createTeamReaderFake({ posts: { a: [post('old', OLD), post('new', NEW)] }, deltaLinks: { a: 'next' } });
  const reader: typeof team = { ...team, postsDelta: async (id, channel, cursor, since) => (channel === 'shut' ? err(REFUSED) : team.postsDelta(id, channel, cursor, since)) };
  const channels = [
    { id: 'a', name: 'General' },
    { id: 'shut', name: 'Board' },
  ];
  await createSyncTeam({ ...shared(files), reader })({ team: { id: 't1', name: 'Crew' }, channels, concurrency: 1, dryRun: false, since: EARLIER });
  return Object.keys(stateOf<TeamState>(files, TEAM).channels['a']?.posts ?? {});
};

const PAPERS = 'kb/SharePoint sites/Papers/.sync-state.json';
const SITE = { id: 's1', name: 'Papers', webUrl: 'https://contoso.sharepoint.com/sites/papers' };
const item = (id: string, lastModified: string): DriveItem => ({ id, name: `${id}.txt`, kind: 'file', size: 10, path: `${id}.txt`, lastModified, cTag: 'c1', webUrl: '' });

const syncSite = async (files: FilesFake): Promise<ReadonlyArray<string>> => {
  const drive = createDriveReaderFake({ pages: [{ items: [item('old', OLD), item('new', NEW)], skipped: 0, deltaLink: 'next' }] });
  const reader: typeof drive = { ...drive, delta: async (ref) => (ref.driveId === 'shut' ? err(REFUSED) : drive.delta(ref)) };
  const deps = shared(files);
  const drives = [
    { id: 'a', name: 'Documents' },
    { id: 'shut', name: 'Board' },
  ];
  await createSyncSite({ ...deps, reader, convertFile: createConvertFile({ ...deps, reader }) })({
    site: SITE,
    drives,
    maxBytes: 1024,
    concurrency: 1,
    dryRun: false,
    since: EARLIER,
  });
  return Object.keys(stateOf<SiteState>(files, PAPERS).drives['a']?.items ?? {});
};

describe('a prune after an earlier day, while one part of the source is not read back to that day', () => {
  it('is not undone for the days of the other chats', async () => {
    const record = (name: string): ChatsState['chats'][string] => ({ name, folder: name, kind: 'group', lastMessageAt: '2026-11-20T09:00:00Z', since: FIRST, days: {} });
    const files = createFilesFake({ texts: { [CHATS]: serializeChatsState({ ...emptyChatsState(), follow: 'all', chats: { a: record('Budget'), left: record('Offsite') } }) } });

    expect(await syncChats(files, [message('m1', OLD)])).toEqual(['2026-09-01']);
    await pruneCopy(files);

    expect(await syncChats(files, [message('m1', OLD), message('m2', NEW)])).toEqual(['2026-12-02']);
  });

  it('is not undone for the posts of the other channels', async () => {
    const start = withChannelCursor(withChannelCursor(emptyTeamState('t1', 'Crew'), 'a', 'General', 'cursor', FIRST), 'shut', 'Board', 'cursor', FIRST);
    const files = createFilesFake({ texts: { [TEAM]: serializeTeamState(start) } });

    expect(await syncTeam(files)).toEqual(['old', 'new']);
    await pruneCopy(files, [{ kind: 'team', id: 't1', name: 'Crew' }]);
    loseCursors(files, TEAM);

    expect(await syncTeam(files)).toEqual(['new']);
  });

  it('is not undone for the files of the other libraries', async () => {
    const library = (name: string): SiteState['drives'][string] => ({ name, pending: [], items: {}, retry: {}, folders: {}, since: FIRST });
    const files = createFilesFake({ texts: { [PAPERS]: serializeSiteState({ ...emptySiteState(SITE), drives: { a: library('Documents'), shut: library('Board') } }) } });

    expect(await syncSite(files)).toEqual(['old', 'new']);
    await pruneCopy(files, [{ kind: 'site', ...SITE }]);
    loseCursors(files, PAPERS);

    expect(await syncSite(files)).toEqual(['new']);
  });
});
