import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { ChannelPost, PostMessage } from '../domain/channel-post.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { emptyTeamState, serializeTeamState, withChannelCursor, withPost } from '../domain/team-state.ts';
import type { PostRecord, TeamState } from '../domain/team-state.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import type { TeamReaderSeed } from '../test-helpers/team-reader-fake.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncTeam } from './sync-team.ts';

const TEAM = { id: 'team-1', name: 'Northwind Leadership' };
const GENERAL = { id: '19:gen@thread.tacv2', name: 'General' };
const ROOT = 'kb/Teams/Northwind Leadership';
const STATE_PATH = `${ROOT}/.sync-state.json`;
const FILE = `${ROOT}/General/2026-09-01/Post a.md`;
const NOTE = 'Teams/Northwind Leadership/General/2026-09-01/Post a.md';
const CURSOR = 'https://graph/delta?token=1';

const message = (id: string, modified: string, over: Partial<PostMessage> = {}): PostMessage => ({
  id,
  modified,
  edited: '',
  deleted: false,
  writerId: 'jane',
  mine: false,
  ...over,
});

const ROOT_MESSAGE = message('a', '2026-09-01T09:00:00Z');
const REPLY = message('r1', '2026-09-02T09:00:00Z');

const post = (lastModified: string, messages: ReadonlyArray<PostMessage> | undefined, over: Partial<ChannelPost> = {}): ChannelPost => ({
  ...{ id: 'a', subject: 'Post a', author: 'Jane Doe', created: '2026-09-01T09:00:00Z', lastModified, deleted: false, webUrl: '', preview: '' },
  ...(messages === undefined ? {} : { messages }),
  ...over,
});

// The post `a` on record, with the marks of its root and one reply, under a cursor taken with replies.
const RECORD: PostRecord = { file: FILE, lastModified: '2026-09-02T09:00:00Z', title: 'Post a', messages: { a: '', r1: '' } };
const filed = (record: PostRecord = RECORD, replies = true): TeamState => {
  const cursored = withChannelCursor(emptyTeamState(TEAM.id, TEAM.name), GENERAL.id, GENERAL.name, CURSOR);
  const state = withPost(cursored, GENERAL.id, GENERAL.name, 'a', record);
  const channel = state.channels[GENERAL.id];
  return replies || channel === undefined ? state : { ...state, channels: { [GENERAL.id]: { ...channel, replies: false } } };
};

type Seeds = {
  readonly state?: TeamState;
  readonly posts?: ReadonlyArray<ChannelPost>;
  readonly reader?: TeamReaderSeed;
  readonly dryRun?: boolean;
  // The change file refuses each row, as a full disk does.
  readonly refuseRows?: boolean;
  // No file moves under the archive.
  readonly moveFails?: boolean;
};

type Synced = {
  readonly changes: ReadonlyArray<Change>;
  readonly files: FilesFake;
  readonly calls: ReadonlyArray<string>;
  readonly result: Awaited<ReturnType<ReturnType<typeof createSyncTeam>>>;
  // The state file as it was when each row was recorded.
  readonly stateAtRecord: ReadonlyArray<string | undefined>;
  readonly warnings: ReadonlyArray<string>;
};

const changesOf = async (seeds: Seeds): Promise<Synced> => {
  const changes: Change[] = [];
  const stateAtRecord: Array<string | undefined> = [];
  const state: Readonly<Record<string, string>> = seeds.state === undefined ? {} : { [STATE_PATH]: serializeTeamState(seeds.state), [FILE]: 'before' };
  const files = createFilesFake({ texts: state, ...(seeds.moveFails === true ? { failMoveWith: { kind: 'write-failed' as const, path: FILE, message: 'held open' } } : {}) });
  const logger = createLoggerFake();
  const reader = createTeamReaderFake({ posts: { [GENERAL.id]: seeds.posts ?? [] }, deltaLinks: { [GENERAL.id]: 'https://graph/delta?token=2' }, ...seeds.reader });
  const syncTeam = createSyncTeam({
    reader,
    files,
    clock: createClockFake('2026-09-11T14:00:00Z'),
    logger,
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
  });
  const recordChanges = async (rows: ReadonlyArray<Change>): Promise<Result<void, StepError>> => {
    stateAtRecord.push(files.written.get(STATE_PATH));
    if (seeds.refuseRows === true) return err({ step: 'recordChanges', cause: 'write-failed', message: 'disk full' });
    changes.push(...rows);
    return ok(undefined);
  };
  const result = await syncTeam({ team: TEAM, channels: [GENERAL], dryRun: seeds.dryRun ?? false, concurrency: 1, recordChanges });
  const warnings = logger.calls.filter((call) => call.level === 'warn').map((call) => call.event);
  return { changes, files, calls: reader.calls, result, stateAtRecord, warnings };
};

const postsIn = (state: string | undefined): Readonly<Record<string, PostRecord>> => (JSON.parse(state ?? '{}') as Partial<TeamState>).channels?.[GENERAL.id]?.posts ?? {};

describe('the rows a team gives for the change file', () => {
  it('a new post is added, keyed by its root post, with each message that shows new, by another person', async () => {
    const { changes } = await changesOf({ posts: [post('2026-09-02T09:00:00Z', [ROOT_MESSAGE, REPLY])] });
    expect(changes).toEqual([
      {
        sourceKind: 'team',
        source: 'Northwind Leadership',
        key: 'a',
        kind: 'added',
        what: ['new_message'],
        who: 'other',
        when: '2026-09-02T09:00:00Z',
        path: NOTE,
        teamId: TEAM.id,
        channelId: GENERAL.id,
        newMessageIds: ['a', 'r1'],
        editedMessageIds: [],
        removedMessageIds: [],
      },
    ]);
  });

  it('a new reply of another person updates the post as a reply, at the time of the reply, and says where the note before went', async () => {
    const reply = message('r2', '2026-09-03T09:00:00Z');
    const { changes, files } = await changesOf({ state: filed(), posts: [post('2026-09-08T09:00:00Z', [ROOT_MESSAGE, REPLY, reply])] });
    expect(changes).toEqual([
      expect.objectContaining({
        kind: 'updated',
        what: ['reply'],
        who: 'other',
        when: '2026-09-03T09:00:00Z',
        archivePath: `_archive/2026-09-11/${NOTE}`,
        newMessageIds: ['r2'],
        editedMessageIds: [],
        removedMessageIds: [],
      }),
    ]);
    expect(postsIn(files.written.get(STATE_PATH))['a']?.messages).toEqual({ a: '', r1: '', r2: '' });
  });

  it('two new replies and an edit give one row at the time of the newest change, by another person when one of them is not yours', async () => {
    const posts = [
      post('2026-09-08T09:00:00Z', [
        ROOT_MESSAGE,
        message('r1', '2026-09-04T09:00:00Z', { edited: 'x', mine: true }),
        message('r2', '2026-09-05T09:00:00Z'),
        message('r3', '2026-09-03T09:00:00Z', { mine: true }),
      ]),
    ];
    const { changes } = await changesOf({ state: filed(), posts });
    expect(changes).toEqual([
      expect.objectContaining({ what: ['reply', 'content'], who: 'other', when: '2026-09-05T09:00:00Z', newMessageIds: ['r2', 'r3'], editedMessageIds: ['r1'] }),
    ]);
  });

  it('a new reply from a read that did not know who you are does not say who wrote it', async () => {
    const { changes } = await changesOf({
      state: filed(),
      posts: [post('2026-09-08T09:00:00Z', [ROOT_MESSAGE, REPLY, message('r2', '2026-09-03T09:00:00Z', { mine: undefined })])],
    });
    expect(changes).toEqual([expect.objectContaining({ what: ['reply'], who: 'unknown' })]);
  });

  it('a reply deleted before, and a reply that came and went between two runs, are not named again', async () => {
    const state = filed({ ...RECORD, messages: { a: '', r1: 'deleted' } });
    const posts = [
      post('2026-09-08T09:00:00Z', [
        ROOT_MESSAGE,
        message('r1', '2026-09-02T09:00:00Z', { deleted: true }),
        message('r2', '2026-09-03T09:00:00Z', { deleted: true }),
        message('r3', '2026-09-04T09:00:00Z'),
      ]),
    ];
    const { changes } = await changesOf({ state, posts });
    expect(changes).toEqual([expect.objectContaining({ what: ['reply'], newMessageIds: ['r3'], removedMessageIds: [] })]);
  });

  it('a new title moves the note, and the row gives the note before', async () => {
    const posts = [post('2026-09-08T09:00:00Z', [ROOT_MESSAGE, REPLY, message('r2', '2026-09-03T09:00:00Z')], { subject: 'Venue' })];
    const { changes } = await changesOf({ state: filed(), posts });
    expect(changes).toEqual([expect.objectContaining({ path: 'Teams/Northwind Leadership/General/2026-09-01/Venue.md', previousPath: NOTE })]);
  });

  it('a new post read without its replies names the post alone, does not say who wrote it, and keeps no marks', async () => {
    const { changes, files } = await changesOf({ posts: [post('2026-09-02T09:00:00Z', undefined)] });
    expect(changes).toEqual([expect.objectContaining({ kind: 'added', who: 'unknown', newMessageIds: ['a'] })]);
    expect(postsIn(files.written.get(STATE_PATH))['a']?.messages).toBeUndefined();
  });

  it('a post with marks read again without its replies gives one row of content', async () => {
    const { changes } = await changesOf({ state: filed(), posts: [post('2026-09-08T09:00:00Z', undefined)] });
    expect(changes).toEqual([expect.objectContaining({ kind: 'updated', what: ['content'], who: 'unknown', when: '2026-09-08T09:00:00Z' })]);
  });

  it('a post that could not be written gives no row and keeps the marks it had', async () => {
    const state = filed({ file: FILE, lastModified: '2026-09-02T09:00:00Z', title: 'Post a' });
    const { changes, files } = await changesOf({ state, posts: [post('2026-09-08T09:00:00Z', [ROOT_MESSAGE, REPLY])], reader: { failPosts: ['a'] } });
    expect(changes).toStrictEqual([]);
    expect(postsIn(files.written.get(STATE_PATH))['a']?.messages).toBeUndefined();
  });

  it('a post deleted in Teams before ask-marcel-office-sync wrote it gives no row', async () => {
    const { changes, result } = await changesOf({ posts: [post('2026-09-07T09:00:00Z', undefined, { deleted: true })] });
    expect(result.ok).toBe(true);
    expect(changes).toStrictEqual([]);
  });

  it('your edit of a reply updates the post as content by you, and names the reply', async () => {
    const edited = message('r1', '2026-09-04T09:00:00Z', { edited: '2026-09-04T09:00:00Z', mine: true });
    const { changes } = await changesOf({ state: filed(), posts: [post('2026-09-08T09:00:00Z', [ROOT_MESSAGE, edited])] });
    expect(changes).toEqual([expect.objectContaining({ what: ['content'], who: 'me', when: '2026-09-04T09:00:00Z', editedMessageIds: ['r1'] })]);
  });

  it('a deleted reply updates the post and does not say who deleted it', async () => {
    const deleted = message('r1', '2026-09-05T09:00:00Z', { deleted: true });
    const { changes } = await changesOf({ state: filed(), posts: [post('2026-09-05T09:00:00Z', [ROOT_MESSAGE, deleted])] });
    expect(changes).toEqual([expect.objectContaining({ what: ['removed_message'], who: 'unknown', removedMessageIds: ['r1'] })]);
  });

  it('a reaction, which changes the post and none of its messages, gives no row', async () => {
    const { changes } = await changesOf({ state: filed(), posts: [post('2026-09-06T09:00:00Z', [ROOT_MESSAGE, REPLY])] });
    expect(changes).toStrictEqual([]);
  });

  it('a post deleted in Teams is removed, at the time it was deleted, with the note it had, where the note went, and the messages it showed', async () => {
    const other = post('2026-09-06T09:00:00Z', undefined, { id: 'b', subject: 'Post b' });
    const deleted = post('2026-09-07T09:00:00Z', undefined, { deleted: true });
    const { changes } = await changesOf({ state: filed({ ...RECORD, messages: { a: '', r0: 'deleted', r1: '' } }), posts: [other, deleted] });
    expect(changes).toContainEqual({
      sourceKind: 'team',
      source: 'Northwind Leadership',
      key: 'a',
      kind: 'removed',
      what: ['removed_message'],
      who: 'unknown',
      when: '2026-09-07T09:00:00Z',
      path: NOTE,
      archivePath: `_archive/2026-09-11/${NOTE}`,
      teamId: TEAM.id,
      channelId: GENERAL.id,
      newMessageIds: [],
      editedMessageIds: [],
      removedMessageIds: ['a', 'r1'],
    });
  });

  it('a post deleted in Teams that ask-marcel-office-sync wrote before the marks names the post alone', async () => {
    const { changes } = await changesOf({
      state: filed({ file: FILE, lastModified: '2026-09-02T09:00:00Z', title: 'Post a' }),
      posts: [post('2026-09-07T09:00:00Z', undefined, { deleted: true })],
    });
    expect(changes).toEqual([expect.objectContaining({ kind: 'removed', removedMessageIds: ['a'] })]);
  });

  it('a post deleted in Teams whose note would not move gives its row with no archive path, and the log says so', async () => {
    const { changes, warnings } = await changesOf({ state: filed(), posts: [post('2026-09-07T09:00:00Z', undefined, { deleted: true })], moveFails: true });
    expect(changes).toEqual([expect.objectContaining({ kind: 'removed', path: NOTE })]);
    expect(changes[0]?.archivePath).toBeUndefined();
    expect(warnings).toContain('archive.failed');
  });

  it('a post written before the marks gives one row of content with no ids', async () => {
    const { changes } = await changesOf({
      state: filed({ file: FILE, lastModified: '2026-09-02T09:00:00Z', title: 'Post a' }),
      posts: [post('2026-09-03T09:00:00Z', [ROOT_MESSAGE, REPLY])],
    });
    expect(changes).toEqual([expect.objectContaining({ kind: 'updated', what: ['content'], who: 'unknown', when: '2026-09-03T09:00:00Z' })]);
    expect(changes[0]?.newMessageIds).toBeUndefined();
  });

  it('a dry run gives no row', async () => {
    expect((await changesOf({ posts: [post('2026-09-02T09:00:00Z', [ROOT_MESSAGE])], dryRun: true })).changes).toStrictEqual([]);
  });
});

describe('the first run on a cursor taken without the replies', () => {
  const unmarked: PostRecord = { file: FILE, lastModified: '2026-09-02T09:00:00Z', title: 'Post a' };

  it('reads the channel again from the start, writes no post that did not change, and keeps the marks of its messages', async () => {
    const { calls, changes, files } = await changesOf({ state: filed(unmarked, false), posts: [post('2026-09-02T09:00:00Z', [ROOT_MESSAGE, REPLY])] });
    expect(calls).toEqual([`postsDelta:${GENERAL.id}:${CURSOR}`, `postsDelta:${GENERAL.id}:fresh`]);
    expect(changes).toStrictEqual([]);
    expect(postsIn(files.written.get(STATE_PATH))['a']?.messages).toEqual({ a: '', r1: '' });
  });
});

describe('the rows of a team on disk before its state', () => {
  it('the row of a new post is recorded while the state file does not yet hold the post', async () => {
    const { stateAtRecord, files } = await changesOf({ posts: [post('2026-09-02T09:00:00Z', [ROOT_MESSAGE])] });
    expect(stateAtRecord).toHaveLength(1);
    expect(postsIn(stateAtRecord[0])['a']).toBeUndefined();
    expect(postsIn(files.written.get(STATE_PATH))['a']).toBeDefined();
  });

  it('a row that cannot be written stops the team before the post is saved', async () => {
    const { result, files } = await changesOf({ posts: [post('2026-09-02T09:00:00Z', [ROOT_MESSAGE])], refuseRows: true });
    expect(result).toEqual(err({ step: 'recordChanges', cause: 'write-failed', message: 'disk full' }));
    expect(postsIn(files.written.get(STATE_PATH))['a']).toBeUndefined();
  });

  it('a row of a deleted post that cannot be written stops the team while the state still holds the post', async () => {
    const { result, files } = await changesOf({ state: filed(), posts: [post('2026-09-07T09:00:00Z', undefined, { deleted: true })], refuseRows: true });
    expect(result).toEqual(err({ step: 'recordChanges', cause: 'write-failed', message: 'disk full' }));
    expect(postsIn(files.written.get(STATE_PATH))['a']).toBeDefined();
  });
});
