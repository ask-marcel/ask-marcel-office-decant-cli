import { describe, expect, it } from 'bun:test';
import type { ChannelPost } from '../domain/channel-post.ts';
import { ok } from '../domain/result.ts';
import { depsOf } from '../test-helpers/ask-again-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import type { TeamReaderSeed } from '../test-helpers/team-reader-fake.ts';
import { createLastTries } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { TeamReaderError } from './ports/team-reader.ts';
import type { SourceRun } from './sync-site.ts';
import { createSyncTeam } from './sync-team.ts';

const NOT_FOUND = { kind: 'permanent', message: 'not found', status: 404 } as const;
const BUSY = { kind: 'throttled', message: 'too many requests' } as const;

// `rows` is the kind of each row of the change file.
type Ran = { readonly done: SourceRun; readonly calls: ReadonlyArray<string>; readonly rows: ReadonlyArray<string> };

const lastTries = createLastTries(async (work) => work());

const noteAt = (files: FilesFake, end: string): string | undefined => [...files.written.keys()].find((path) => path.endsWith(end));

const ledger = (files: FilesFake, state: string): object => (JSON.parse(files.written.get(state) ?? '{}') as { readonly retry?: object }).retry ?? {};

const CHANGED = '2026-09-08T09:00:00Z';
const DELETED = '2026-09-10T12:00:00Z';
const TEAM = 'kb/Teams/Leads/.sync-state.json';

const post = (id: string, lastModified = CHANGED): ChannelPost => ({
  id,
  subject: `Post ${id}`,
  author: 'Jane Doe',
  created: lastModified,
  lastModified,
  deleted: false,
  webUrl: '',
  preview: '',
});

type PostTurn = { readonly now: string; readonly seed: TeamReaderSeed; readonly since?: string; readonly lastTries?: LastTries; readonly cutWhole?: boolean };

const teamRun = async (files: FilesFake, turn: PostTurn): Promise<Ran> => {
  const fake = createTeamReaderFake(turn.seed);
  const reader: typeof fake = {
    ...fake,
    postsDelta: async (team, channel, cursor, since) => {
      const answer = await fake.postsDelta(team, channel, cursor, since);
      return answer.ok && cursor === undefined && turn.cutWhole === true ? ok({ posts: answer.value.posts }) : answer;
    },
  };
  const rows: string[] = [];
  const recordChanges: RecordChanges = async (changes) => {
    rows.push(...changes.map((change) => change.kind));
    return ok(undefined);
  };
  const input = { team: { id: 'team', name: 'Leads' }, channels: [{ id: 'c1', name: 'General' }], dryRun: false, concurrency: 1, recordChanges };
  const deps = depsOf({ files, now: turn.now, refused: false, first: false, lastTries: turn.lastTries ?? lastTries });
  const run = await createSyncTeam({ ...deps, reader })({ ...input, ...(turn.since === undefined ? {} : { since: turn.since }) });
  if (!run.ok) throw new Error(run.error.message);
  return { done: run.value, calls: reader.calls, rows };
};

const postsWithoutCursor = async (first = CHANGED): Promise<FilesFake> => {
  const files = createFilesFake();
  await teamRun(files, { now: '2026-09-10T10:00:00Z', seed: { posts: { c1: [post('a', first), post('b')] } } });
  return files;
};

// A whole read that names the post `b` alone, with the cursor that closes it.
const WHOLE: TeamReaderSeed = { posts: { c1: [post('b')] }, deltaLinks: { c1: 'one' } };
const refusing = (error: TeamReaderError): TeamReaderSeed => ({ ...WHOLE, failDeleted: { a: error } });

describe('a post deleted before its channel has its first cursor', () => {
  it('goes to the archive when a whole read does not name it and Teams says that it was deleted', async () => {
    const files = await postsWithoutCursor();
    const note = noteAt(files, 'Post a.md') ?? '';

    const ran = await teamRun(files, { now: '2026-09-11T10:00:00Z', seed: { ...WHOLE, deleted: { a: DELETED } } });

    expect(ran.calls.filter((call) => call.startsWith('postDeleted'))).toEqual(['postDeleted:a']);
    expect(ran.rows).toEqual(['removed']);
    expect(ran.done.summary).toMatchObject({ archived: 1, failed: 0 });
    expect(files.written.has(note)).toBe(false);
    expect(noteAt(files, 'Post a.md')).toContain('_archive/2026-09-11/');
  });

  // Replies that Teams refuses fail the post, and say nothing of whether it is there.
  it('goes, while a post of the same read whose replies are refused stays and is named', async () => {
    const files = await postsWithoutCursor();
    const text = files.written.get(noteAt(files, 'Post b.md') ?? '') ?? 'none';

    const ran = await teamRun(files, {
      now: '2026-09-11T10:00:00Z',
      seed: { ...WHOLE, posts: { c1: [post('b', '2026-09-10T11:00:00Z')] }, failPosts: ['b'], deleted: { a: DELETED } },
    });

    expect(ran.calls.filter((call) => call.startsWith('postDeleted'))).toEqual(['postDeleted:a']);
    expect(ran.done.summary).toMatchObject({ archived: 1, failed: 1 });
    expect(noteAt(files, 'Post a.md')).toContain('_archive/2026-09-11/');
    expect(noteAt(files, 'Post b.md')).not.toContain('_archive');
    expect([...files.written.values()]).toContain(text);
    expect(Object.keys(ledger(files, TEAM))).toEqual(['b']);
  });

  it('goes to the archive when Teams does not have it at all', async () => {
    const files = await postsWithoutCursor();

    const ran = await teamRun(files, { now: '2026-09-11T10:00:00Z', seed: refusing(NOT_FOUND) });

    expect(ran.rows).toEqual(['removed']);
    expect(ledger(files, TEAM)).toStrictEqual({});
  });

  it('stays, and is not asked for, when the pages of the read were cut', async () => {
    const files = await postsWithoutCursor();

    const ran = await teamRun(files, { now: '2026-09-11T10:00:00Z', seed: { posts: { c1: [post('b')] }, deleted: { a: DELETED } } });

    expect(ran.calls).not.toContain('postDeleted:a');
    expect(noteAt(files, 'Post a.md')).not.toContain('_archive');
  });

  it('is not asked for by a read on from a cursor, which names only what changed', async () => {
    const files = await postsWithoutCursor();
    await teamRun(files, { now: '2026-09-11T10:00:00Z', seed: { ...WHOLE, posts: { c1: [post('a'), post('b')] } } });

    const ran = await teamRun(files, { now: '2026-09-12T10:00:00Z', seed: { ...WHOLE, postsFrom: { one: [] }, deleted: { a: DELETED } } });

    expect(ran.calls).not.toContain('postDeleted:a');
  });

  it('stays, and is not asked for, when its last change is before the kept day', async () => {
    const files = await postsWithoutCursor();

    const ran = await teamRun(files, { now: '2026-09-11T10:00:00Z', since: '2026-09-09', seed: { ...WHOLE, deleted: { a: DELETED } } });

    expect(ran.calls).not.toContain('postDeleted:a');
    expect(noteAt(files, 'Post a.md')).not.toContain('_archive');
  });

  it.each([
    ['2026-01-11T09:00:00Z', false],
    ['2026-01-11T11:00:00Z', true],
  ])('of %s is asked for only when a whole read of Teams, eight months, still reaches it', async (changed, asked) => {
    const files = await postsWithoutCursor(changed);

    const ran = await teamRun(files, { now: '2026-09-11T10:00:00Z', since: '2026-01-01', seed: { ...WHOLE, deleted: { a: DELETED } } });

    expect(ran.calls.includes('postDeleted:a')).toBe(asked);
    expect(noteAt(files, 'Post a.md')?.includes('_archive')).toBe(asked);
  });

  it('stays as it is when Teams still has it, although the read did not name it', async () => {
    const files = await postsWithoutCursor();

    const ran = await teamRun(files, { now: '2026-09-11T10:00:00Z', seed: WHOLE });

    expect(ran.calls).toContain('postDeleted:a');
    expect(ran.rows).toStrictEqual([]);
    expect(noteAt(files, 'Post a.md')).not.toContain('_archive');
  });

  it('stays, with nothing to ask again, when Teams will not speak of it', async () => {
    const files = await postsWithoutCursor();

    const ran = await teamRun(files, { now: '2026-09-11T10:00:00Z', seed: refusing({ kind: 'permanent', message: 'UnknownError', status: 403 }) });

    expect(ran.rows).toStrictEqual([]);
    expect(ran.done.summary.failed).toBe(0);
    expect(ledger(files, TEAM)).toStrictEqual({});
    expect(noteAt(files, 'Post a.md')).not.toContain('_archive');
  });

  it('is named and asked for again in the next run when Teams did not answer', async () => {
    const files = await postsWithoutCursor();

    const busy = await teamRun(files, { now: '2026-09-11T10:00:00Z', seed: refusing(BUSY) });
    expect(busy.rows).toStrictEqual([]);
    expect(busy.done.notes.failed).toEqual([{ path: 'General/Post a', reason: 'too many requests' }]);
    expect(busy.done.summary.failed).toBe(1);
    const next = await teamRun(files, { now: '2026-09-11T11:00:00Z', seed: { ...WHOLE, postsFrom: { one: [] }, deleted: { a: DELETED } } });

    expect(next.rows).toEqual(['removed']);
    expect(ledger(files, TEAM)).toStrictEqual({});
  });

  it('is asked for one time a day once it is out of tries, and still goes when Teams answers', async () => {
    const files = await postsWithoutCursor();
    const seed = { ...refusing(BUSY), postsFrom: { one: [] } };
    for (const hour of ['10', '11', '12']) await teamRun(files, { now: `2026-09-11T${hour}:00:00Z`, seed });

    const sameDay = await teamRun(files, { now: '2026-09-11T13:00:00Z', seed });
    const nextDay = await teamRun(files, { now: '2026-09-12T10:00:00Z', seed });
    const answered = await teamRun(files, { now: '2026-09-13T10:00:00Z', seed: { ...WHOLE, postsFrom: { one: [] }, deleted: { a: DELETED } } });

    expect([sameDay, nextDay, answered].map(({ calls }) => calls.includes('postDeleted:a'))).toEqual([false, true, true]);
    expect(nextDay.done.notes.failed).toStrictEqual([]);
    expect(answered.rows).toEqual(['removed']);
  });

  it('stays in the ledger on a day when the tries of the source stop before its turn', async () => {
    const files = await postsWithoutCursor();
    const seed = { ...refusing(BUSY), postsFrom: { one: [] } };
    for (const hour of ['10', '11', '12']) await teamRun(files, { now: `2026-09-11T${hour}:00:00Z`, seed });
    const before = ledger(files, TEAM);

    const ran = await teamRun(files, { now: '2026-09-12T10:00:00Z', seed, lastTries: async () => undefined });

    expect(ran.calls).not.toContain('postDeleted:a');
    expect(ledger(files, TEAM)).toStrictEqual(before);
  });
});

describe('a post out of tries that never landed, when the read made for it is cut short', () => {
  // A read from the start gives one page and no cursor; a read on from the cursor gives nothing new.
  const cut: TeamReaderSeed = { posts: { c1: [post('b')] }, postsFrom: { one: [] }, deltaLinks: { c1: 'one' } };
  const cutRun = async (files: FilesFake, now: string): Promise<Ran> => teamRun(files, { now, seed: cut, cutWhole: true });

  it('is not forgotten: it is asked for one time a day, and lands when a read goes to its end', async () => {
    const files = createFilesFake();
    const named = { posts: { c1: [post('a'), post('b')] }, deltaLinks: { c1: 'one' } };
    for (const hour of ['10', '11', '12', '13']) await teamRun(files, { now: `2026-09-10T${hour}:00:00Z`, seed: { ...named, failPosts: ['a'] } });

    const first = await cutRun(files, '2026-09-11T10:00:00Z');
    const sameDay = await cutRun(files, '2026-09-11T11:00:00Z');
    const whole = await teamRun(files, { now: '2026-09-12T10:00:00Z', seed: { ...named, postsFrom: { one: [] } } });

    expect([first, sameDay, whole].map(({ calls }) => calls.filter((call) => call === 'postsDelta:c1:fresh').length)).toEqual([1, 0, 1]);
    expect(whole.calls).toContain('postsDelta:c1:one');
    expect(noteAt(files, 'Post a.md')).toBeDefined();
    expect(ledger(files, TEAM)).toStrictEqual({});
  });

  it('is written on that day when the cut read names it', async () => {
    const files = createFilesFake();
    const named = { posts: { c1: [post('a'), post('b')] }, postsFrom: { one: [] }, deltaLinks: { c1: 'one' } };
    for (const hour of ['10', '11', '12', '13']) await teamRun(files, { now: `2026-09-10T${hour}:00:00Z`, seed: { ...named, failPosts: ['a'] } });

    await teamRun(files, { now: '2026-09-11T10:00:00Z', seed: named, cutWhole: true });

    expect(noteAt(files, 'Post a.md')).toBeDefined();
    expect(ledger(files, TEAM)).toStrictEqual({});
  });

  it('of version 0.3.0 gets its channel when the cut read names it, although it does not render', async () => {
    const files = createFilesFake();
    const named = { posts: { c1: [post('a'), post('b')] }, postsFrom: { one: [] }, deltaLinks: { c1: 'one' } };
    for (const hour of ['10', '11', '12', '13']) await teamRun(files, { now: `2026-09-10T${hour}:00:00Z`, seed: { ...named, failPosts: ['a'] } });
    const state = JSON.parse(files.written.get(TEAM) ?? '{}') as { readonly retry: Readonly<Record<string, object>> };
    files.written.set(TEAM, JSON.stringify({ ...state, retry: { a: { ...state.retry['a'], place: undefined } } }));

    await teamRun(files, { now: '2026-09-11T10:00:00Z', seed: { ...named, failPosts: ['a'] }, cutWhole: true });

    expect(ledger(files, TEAM)).toMatchObject({ a: { place: 'c1' } });
    expect(ledger(files, TEAM)).not.toMatchObject({ a: { searchRefused: { c1: '2026-09-11' } } });
  });
});

describe('a channel read again for an earlier day, when that read is cut short', () => {
  it('is read for that day once more in the next run, so no post of the days between is missed', async () => {
    const files = createFilesFake();
    const both = { posts: { c1: [post('a'), post('b')] }, postsFrom: { one: [] }, deltaLinks: { c1: 'one' } };
    await teamRun(files, { now: '2026-09-10T10:00:00Z', since: '2026-09-09', seed: both });
    expect(noteAt(files, 'Post a.md')).toBeUndefined();

    await teamRun(files, { now: '2026-09-11T10:00:00Z', since: '2026-09-01', seed: { ...both, posts: { c1: [post('b')] } }, cutWhole: true });
    await teamRun(files, { now: '2026-09-11T11:00:00Z', since: '2026-09-01', seed: both });

    expect(noteAt(files, 'Post a.md')).toBeDefined();
  });
});

describe('a prune of a channel whose first copy never came to its end', () => {
  it.each([
    ['cut short', { cutWhole: true }, []],
    ['held for a post that does not render', {}, ['b']],
  ])('%s: an earlier day by hand brings the posts before the prune', async (_why, turn, failPosts) => {
    const files = createFilesFake();
    const both = { posts: { c1: [post('a'), post('b', '2026-09-10T08:00:00Z')] }, deltaLinks: { c1: 'one' } };
    await teamRun(files, { ...turn, now: '2026-09-10T10:00:00Z', since: '2026-09-09', seed: { ...both, failPosts } });
    files.written.set(TEAM, JSON.stringify({ ...(JSON.parse(files.written.get(TEAM) ?? '{}') as object), prunedBefore: '2026-09-09' }));

    const ran = await teamRun(files, { now: '2026-09-10T11:00:00Z', since: '2026-09-01', seed: both });

    expect(ran.calls.filter((call) => call.startsWith('postsDelta'))).toHaveLength(1);
    expect(noteAt(files, 'Post a.md')).toBeDefined();
  });
});
