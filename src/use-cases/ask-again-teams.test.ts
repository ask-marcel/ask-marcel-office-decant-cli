import { describe, expect, it } from 'bun:test';
import type { ChannelPost } from '../domain/channel-post.ts';
import { err } from '../domain/result.ts';
import { depsOf } from '../test-helpers/ask-again-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import type { TeamReaderSeed } from '../test-helpers/team-reader-fake.ts';
import { withGivenUpAgain } from './given-up-again.ts';
import { createLastTries } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import type { ChannelSummary, TeamReaderError } from './ports/team-reader.ts';
import type { StepError } from './ports/step-error.ts';
import type { Result } from '../domain/result.ts';
import type { SourceRun } from './sync-site.ts';
import { createSyncTeam } from './sync-team.ts';

const CHANGED = '2026-09-08T09:00:00Z';
const STATE = 'kb/Teams/Leads/.sync-state.json';
const GENERAL: ChannelSummary = { id: 'c1', name: 'General' };
const PLANNING: ChannelSummary = { id: 'c2', name: 'Planning' };
const RENAMED: ChannelSummary = { id: 'c1', name: 'Everybody' };
const BUSY: TeamReaderError = { kind: 'throttled', message: 'too many requests' };

const post = (id: string): ChannelPost => ({ id, subject: `Post ${id}`, author: 'Jane Doe', created: CHANGED, lastModified: CHANGED, deleted: false, webUrl: '', preview: '' });

type Run = {
  readonly day: number;
  readonly channels: ReadonlyArray<ChannelSummary>;
  readonly seed?: TeamReaderSeed;
  // Channels whose read from the start is refused, and why; and the refusal of every post.
  readonly refusedWhole?: Readonly<Record<string, TeamReaderError>>;
  readonly refusedCursor?: Readonly<Record<string, TeamReaderError>>;
  readonly refusedPosts?: TeamReaderError;
  readonly lastTries?: LastTries;
};

type Ran = { readonly run: Result<SourceRun, StepError>; readonly calls: ReadonlyArray<string> };

const teamRun = async (files: FilesFake, turn: Run): Promise<Ran> => {
  const posts = { c1: [post('a')], c2: [post('c')] };
  const fake = createTeamReaderFake({ posts, deltaLinks: { c1: 'one', c2: 'two' }, postsFrom: { one: [], two: [] }, ...turn.seed });
  const calls: string[] = [];
  const reader: typeof fake = {
    ...fake,
    postsDelta: async (team, channel, cursor, since) => {
      const refused = (cursor === undefined ? turn.refusedWhole : turn.refusedCursor)?.[channel];
      calls.push(`${channel}:${cursor ?? 'fresh'}`);
      return refused === undefined ? fake.postsDelta(team, channel, cursor, since) : err(refused);
    },
    postMarkdown: async (team, channel, id) => {
      calls.push(`post:${id}`);
      return turn.refusedPosts === undefined ? fake.postMarkdown(team, channel, id) : err(turn.refusedPosts);
    },
  };
  const deps = depsOf({ files, now: `2026-09-${String(turn.day)}T14:00:00Z`, refused: false, first: false, lastTries: turn.lastTries ?? createLastTries(async (work) => work()) });
  const run = await createSyncTeam({ ...deps, reader })({ team: { id: 'team', name: 'Leads' }, channels: turn.channels, dryRun: false, concurrency: 1 });
  return { run, calls };
};

const BOTH = [GENERAL, PLANNING];

// The post `a` of the first channel is given up, and the cursors went past it.
const givenUp = async (): Promise<FilesFake> => {
  const files = createFilesFake();
  for (let run = 0; run < 4; run += 1) await teamRun(files, { day: 10, channels: BOTH, seed: { failPosts: ['a'] } });
  return files;
};

type Ledger = Readonly<Record<string, { readonly place?: string; readonly asked?: string; readonly searched?: ReadonlyArray<string> }>>;

const ledger = (files: FilesFake): Ledger => (JSON.parse(files.written.get(STATE) ?? '{}') as { readonly retry?: Ledger }).retry ?? {};

const landed = (files: FilesFake): boolean => [...files.written.keys()].some((path) => path.endsWith('Post a.md'));

// The disk as version 0.3.0 left it: no day and no id of the channel, under the name it had once.
const olderDisk = (files: FilesFake, name: string): FilesFake => {
  const state = JSON.parse(files.written.get(STATE) ?? '{}') as { readonly retry: Readonly<Record<string, object>> };
  const retry = { a: { ...state.retry['a'], asked: undefined, place: undefined, name: `${name}/Post a` } };
  files.written.set(STATE, JSON.stringify({ ...state, retry }));
  return { ...files, readText: withGivenUpAgain(files).readText };
};

describe('a post given up in a channel that has another name now', () => {
  it('is asked for in that channel alone, and lands', async () => {
    const files = await givenUp();

    const { calls } = await teamRun(files, { day: 11, channels: [RENAMED, PLANNING] });

    expect(landed(files)).toBe(true);
    expect(calls).toEqual(['c2:two', 'c1:one', 'c1:fresh', 'post:a']);
    expect(ledger(files)).toStrictEqual({});
  });

  it('is asked for in every channel when version 0.3.0 gave it up, which kept only the old name', async () => {
    const files = olderDisk(await givenUp(), 'Before');

    const { calls } = await teamRun(files, { day: 11, channels: [PLANNING, GENERAL] });

    expect(landed(files)).toBe(true);
    expect(calls).toEqual(['c2:two', 'c2:fresh', 'c1:one', 'c1:fresh', 'post:a']);
  });

  // Two channels exchanged their names after version 0.3.0 gave the post up.
  it('is found in the channel that holds it, and not taken for gone in the one that has its old name', async () => {
    const files = olderDisk(await givenUp(), 'General');

    await teamRun(files, {
      day: 11,
      channels: [
        { id: 'c2', name: 'General' },
        { id: 'c1', name: 'Planning' },
      ],
    });

    expect(landed(files)).toBe(true);
  });

  it('is kept by a run that takes a part of the channels, and lands in the next run with all of them', async () => {
    const files = olderDisk(await givenUp(), 'General');

    const part = await teamRun(files, { day: 11, channels: [PLANNING] });
    const kept = ledger(files)['a'];
    const again = await teamRun(files, { day: 12, channels: [PLANNING] });
    const all = await teamRun(files, { day: 12, channels: BOTH });

    expect(part.calls).toEqual(['c2:two', 'c2:fresh']);
    expect(again.calls).toEqual(['c2:two']);
    expect(kept?.searched).toEqual(['c2']);
    expect(landed(files)).toBe(true);
    expect(all.calls).not.toContain('c2:fresh');
  });

  it('is kept while a channel gives no access, and lands when the access is back', async () => {
    const files = olderDisk(await givenUp(), 'General');
    const refused = { c1: { kind: 'permanent', message: 'no access', status: 403 } } as const;

    await teamRun(files, { day: 11, channels: BOTH, seed: { posts: {} }, refusedWhole: refused, refusedCursor: refused });
    const kept = Object.keys(ledger(files));
    await teamRun(files, { day: 12, channels: BOTH });

    expect(kept).toEqual(['a']);
    expect(landed(files)).toBe(true);
  });

  it('is of the channel that names it, also when this run leaves it or cannot write it', async () => {
    const left = olderDisk(await givenUp(), 'Before');
    const failed = olderDisk(await givenUp(), 'Before');
    let asked = 0;
    // The read of the channel is made, and the post itself is left for the next run.
    const lastTries: LastTries = async (work) => {
      asked += 1;
      return asked === 1 ? work() : undefined;
    };

    await teamRun(left, { day: 11, channels: BOTH, lastTries });
    await teamRun(failed, { day: 11, channels: BOTH, seed: { failPosts: ['a'] } });

    expect(ledger(left)['a']).toMatchObject({ place: 'c1', asked: '1970-01-01' });
    expect(ledger(failed)['a']).toMatchObject({ place: 'c1', asked: '2026-09-11' });
  });

  it('is forgotten when no channel holds it', async () => {
    const files = olderDisk(await givenUp(), 'Before');

    await teamRun(files, { day: 11, channels: BOTH, seed: { posts: {} } });

    expect(ledger(files)).toStrictEqual({});
  });

  it('is kept while one channel cannot be read from its start', async () => {
    const files = olderDisk(await givenUp(), 'Before');

    await teamRun(files, { day: 11, channels: BOTH, seed: { posts: {} }, refusedWhole: { c2: BUSY } });

    expect(Object.keys(ledger(files))).toEqual(['a']);
  });
});

describe('a channel read again from its start, for a post given up, when that read is refused', () => {
  it('goes on from its cursor, names the post, and asks again on the next day', async () => {
    const files = await givenUp();
    const seed: TeamReaderSeed = { postsFrom: { one: [post('new')], two: [] } };

    const { run } = await teamRun(files, { day: 11, channels: BOTH, seed, refusedWhole: { c1: BUSY } });

    expect(run.ok && run.value.summary.failed).toBe(0);
    expect([...files.written.keys()].some((path) => path.endsWith('Post new.md'))).toBe(true);
    expect(ledger(files)['a']?.asked).toBe('2026-09-11');
    expect(run.ok && run.value.notes.gaveUp).toHaveLength(1);

    await teamRun(files, { day: 12, channels: BOTH });
    expect(landed(files)).toBe(true);
  });

  it('keeps its waits, since one busy page would end a read of many pages, and the post does not', async () => {
    const files = await givenUp();
    let hurried = 0;
    const lastTries = createLastTries(async (work) => {
      hurried += 1;
      return work();
    });

    const { calls } = await teamRun(files, { day: 11, channels: BOTH, lastTries });

    expect(calls).toEqual(['c2:two', 'c1:one', 'c1:fresh', 'post:a']);
    expect(hurried).toBe(1);
  });

  it('ends the run when the sign-in ended', async () => {
    const files = await givenUp();

    const { run } = await teamRun(files, { day: 11, channels: BOTH, refusedWhole: { c1: { kind: 'auth', message: 'sign in' } } });

    expect(run.ok ? undefined : run.error).toEqual({ step: 'postsDelta', cause: 'auth', message: 'sign in' });
  });

  it('counts as a busy answer: after three channels the others are left for the next run', async () => {
    const files = createFilesFake();
    const channels = ['c1', 'c2', 'c3', 'c4'].map((id) => ({ id, name: `Channel ${id}` }));
    const posts = Object.fromEntries(channels.map(({ id }) => [id, [post(`p-${id}`)]]));
    const seed = { posts, deltaLinks: Object.fromEntries(channels.map(({ id }) => [id, id])), postsFrom: Object.fromEntries(channels.map(({ id }) => [id, []])) };
    for (let run = 0; run < 4; run += 1) await teamRun(files, { day: 10, channels, seed: { ...seed, failPosts: channels.map(({ id }) => `p-${id}`) } });

    const { calls } = await teamRun(files, { day: 11, channels, seed, refusedWhole: { c1: BUSY, c2: BUSY, c3: BUSY } });

    const next = await teamRun(files, { day: 12, channels, seed, refusedWhole: { c1: BUSY, c2: BUSY, c3: BUSY } });

    expect(calls.filter((call) => call.endsWith(':fresh'))).toEqual(['c1:fresh', 'c2:fresh', 'c3:fresh']);
    expect(next.calls.filter((call) => call.endsWith(':fresh'))[0]).toBe('c4:fresh');
    expect(Object.keys(ledger(files))).toEqual(['p-c1', 'p-c2', 'p-c3']);
  });
});

describe('two channels with posts given up on different days', () => {
  it('come in the order of the post that waits longest, whatever its place in the ledger', async () => {
    const files = await givenUp();
    const state = JSON.parse(files.written.get(STATE) ?? '{}') as { readonly retry: Readonly<Record<string, object>> };
    const day = (place: string, asked: string): object => ({ ...state.retry['a'], place, asked });
    files.written.set(STATE, JSON.stringify({ ...state, retry: { young: day('c1', '2026-09-09'), old: day('c1', '2026-09-05'), middle: day('c2', '2026-09-07') } }));

    const { calls } = await teamRun(files, { day: 11, channels: [PLANNING, GENERAL] });

    expect(calls.filter((call) => call.endsWith(':fresh'))).toEqual(['c1:fresh', 'c2:fresh']);
  });
});

describe('many posts given up while Microsoft is busy', () => {
  it('are asked for three in a run, those that wait longest first', async () => {
    const files = createFilesFake();
    const ids = ['a', 'b', 'd', 'e', 'f'];
    const channels = [GENERAL];
    const seed = { posts: { c1: ids.map(post) } };
    for (let run = 0; run < 4; run += 1) await teamRun(files, { day: 10, channels, seed: { ...seed, failPosts: ids } });
    const asked = async (day: number): Promise<ReadonlyArray<string>> =>
      (await teamRun(files, { day, channels, seed, refusedPosts: BUSY })).calls.filter((call) => call.startsWith('post:'));

    expect(await asked(11)).toEqual(['post:a', 'post:b', 'post:d']);
    expect(await asked(12)).toEqual(['post:e', 'post:f', 'post:a']);
  });
});

describe('the cursor of a channel, while one post is refused on every day', () => {
  const cursor = (files: FilesFake): unknown =>
    (JSON.parse(files.written.get(STATE) ?? '{}') as { readonly channels?: Readonly<Record<string, { readonly deltaLink?: string }>> }).channels?.['c1']?.deltaLink;

  it('moves on after three runs, and the post is asked for one time a day', async () => {
    const files = createFilesFake();
    const calls: string[] = [];
    const cursors: unknown[] = [];
    for (const day of [10, 11, 12, 13, 14]) {
      calls.push((await teamRun(files, { day, channels: [GENERAL], seed: { failPosts: ['a'] } })).calls.join(' '));
      cursors.push(cursor(files));
    }

    expect(cursors).toEqual([undefined, undefined, undefined, 'one', 'one']);
    expect(calls).toEqual(['c1:fresh post:a', 'c1:fresh post:a', 'c1:fresh post:a', 'c1:fresh post:a', 'c1:one c1:fresh post:a']);
  });

  it('moves on as well when the post has a new reply in each run, and the post lands when it can', async () => {
    const files = createFilesFake();
    const seedOf = (day: number): TeamReaderSeed => ({ posts: { c1: [{ ...post('a'), lastModified: `2026-09-${String(day)}T09:00:00Z` }] } });
    for (const day of [10, 11, 12, 13]) await teamRun(files, { day, channels: [GENERAL], seed: { ...seedOf(day), failPosts: ['a'] } });

    expect(cursor(files)).toBe('one');
    expect(ledger(files)['a']).toMatchObject({ attempts: 1, runs: 4, place: 'c1' });

    await teamRun(files, { day: 14, channels: [GENERAL], seed: seedOf(13) });
    expect(landed(files)).toBe(true);
    expect(ledger(files)).toStrictEqual({});
  });
});
