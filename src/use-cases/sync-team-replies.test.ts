import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { ChannelPost, PostMessage } from '../domain/channel-post.ts';
import { ok } from '../domain/result.ts';
import { emptyTeamState, serializeTeamState, withChannelCursor, withPost } from '../domain/team-state.ts';
import type { TeamState } from '../domain/team-state.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import type { TeamReaderSeed } from '../test-helpers/team-reader-fake.ts';
import type { SourceRun } from './sync-site.ts';
import { createSyncTeam } from './sync-team.ts';

const TEAM = { id: 'team-1', name: 'Northwind Leadership' };
const GENERAL = { id: '19:gen@thread.tacv2', name: 'General' };
const ROOT = 'kb/Teams/Northwind Leadership';
const STATE_PATH = `${ROOT}/.sync-state.json`;
const FILE = `${ROOT}/General/2026-09-01/Venue.md`;
const CURSOR = 'https://graph/delta?token=1';

const message = (id: string): PostMessage => ({
  id,
  modified: '2026-09-02T09:00:00Z',
  edited: '',
  deleted: false,
  writerId: 'jane',
  mine: false,
});

const venue = (over: Partial<ChannelPost> = {}): ChannelPost => ({
  ...{
    id: 'a',
    subject: 'Venue',
    author: 'Jane Doe',
    created: '2026-09-01T09:00:00Z',
    lastModified: '2026-09-08T09:00:00Z',
    deleted: false,
    webUrl: '',
    preview: '',
  },
  messages: ['a', 'r1', 'r2', 'r3'].map(message),
  ...over,
});

// The post on record with one reply, as a run before filed it.
const filed: TeamState = withPost(withChannelCursor(emptyTeamState(TEAM.id, TEAM.name), GENERAL.id, GENERAL.name, CURSOR), GENERAL.id, GENERAL.name, 'a', {
  file: FILE,
  lastModified: '2026-09-02T09:00:00Z',
  title: 'Venue',
  messages: { a: '', r1: '' },
});

type Synced = {
  readonly run: SourceRun | undefined;
  readonly changes: ReadonlyArray<Change>;
  readonly files: FilesFake;
};

const synced = async (reader: TeamReaderSeed, state?: TeamState): Promise<Synced> => {
  const changes: Change[] = [];
  const files = createFilesFake({
    texts:
      state === undefined
        ? {}
        : {
            [STATE_PATH]: serializeTeamState(state),
            [FILE]: 'the note before',
          },
  });
  const syncTeam = createSyncTeam({
    reader: createTeamReaderFake({
      posts: { [GENERAL.id]: [venue()] },
      deltaLinks: { [GENERAL.id]: 'https://graph/delta?token=2' },
      ...reader,
    }),
    files,
    clock: createClockFake('2026-09-11T14:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
  });
  const recordChanges = async (rows: ReadonlyArray<Change>): Promise<ReturnType<typeof ok<void>>> => {
    changes.push(...rows);
    return ok(undefined);
  };
  const result = await syncTeam({
    team: TEAM,
    channels: [GENERAL],
    dryRun: false,
    concurrency: 1,
    recordChanges,
  });
  return { run: result.ok ? result.value : undefined, changes, files };
};

const cursorIn = (files: FilesFake): string | undefined => (JSON.parse(files.written.get(STATE_PATH) ?? '{}') as Partial<TeamState>).channels?.[GENERAL.id]?.deltaLink;

describe('a Teams post whose replies are not all read', () => {
  it('a post that could not be read keeps the note it had, gives no row, is named as failed, and its channel is asked again from the same place', async () => {
    const { run, changes, files } = await synced({ failPosts: ['a'] }, filed);

    expect(files.written.get(FILE)).toBe('the note before');
    expect(files.moves).toHaveLength(0);
    expect(changes).toHaveLength(0);
    expect(run?.notes.failed).toEqual([{ path: 'General/Venue', reason: 'cannot render a' }]);
    expect(cursorIn(files)).toBe(CURSOR);
  });

  it('a post with only its newest replies says so in its note, its front matter and the report', async () => {
    const { run, files } = await synced({ newestReplies: { a: 2 } });

    const note = files.written.get(FILE) ?? '';
    expect(note).toContain('### rendered a\n\n_This note holds the 2 newest replies. Open the post in Teams to read the older ones._');
    expect(note).toContain('reply_ids:\n  - r2\n  - r3\n');
    expect(run?.summary).toMatchObject({ converted: 1, skipped: 1, failed: 0 });
    expect(run?.notes.skipped).toEqual([
      {
        path: 'General/Venue, older replies (1)',
        reason: 'the note holds the 2 newest replies of a post',
      },
    ]);
    expect(cursorIn(files)).toBe('https://graph/delta?token=2');
  });

  it('a row names no reply that the note does not hold, for a new post and for one on record', async () => {
    const added = await synced({ newestReplies: { a: 2 } });
    const updated = await synced({ newestReplies: { a: 1 } }, filed);

    expect(added.changes.map((change) => change.newMessageIds)).toEqual([['a', 'r2', 'r3']]);
    expect(updated.changes.map((change) => change.newMessageIds)).toEqual([['r3']]);
  });

  it('a post read without its messages, or with no more replies than the note holds, is named with no number', async () => {
    const unread = await synced({
      newestReplies: { a: 2 },
      posts: { [GENERAL.id]: [venue({ messages: undefined })] },
    });
    const few = await synced({ newestReplies: { a: 5 } });

    expect(unread.run?.notes.skipped[0]?.path).toBe('General/Venue, older replies');
    expect(few.run?.notes.skipped[0]?.path).toBe('General/Venue, older replies');
    expect(few.changes.map((change) => change.newMessageIds)).toEqual([['a', 'r1', 'r2', 'r3']]);
  });
});
