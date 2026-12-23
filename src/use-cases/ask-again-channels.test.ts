import { describe, expect, it } from 'bun:test';
import type { ChannelPost } from '../domain/channel-post.ts';
import { depsOf } from '../test-helpers/ask-again-sources.ts';
import type { Turn } from '../test-helpers/ask-again-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import type { TeamReaderFake, TeamReaderSeed } from '../test-helpers/team-reader-fake.ts';
import { createSyncTeam } from './sync-team.ts';

const CHANGED = '2026-09-08T09:00:00Z';
const TEAM_STATE = 'kb/Teams/Leads/.sync-state.json';

const post = (id: string): ChannelPost => ({ id, subject: `Post ${id}`, author: 'Jane Doe', created: CHANGED, lastModified: CHANGED, deleted: false, webUrl: '', preview: '' });

const turnOn = (files: FilesFake, day: number): Turn => ({ files, now: `2026-09-${String(day)}T14:00:00Z`, refused: false, first: false });

const teamRun = async (files: FilesFake, day: number, seed: TeamReaderSeed): Promise<TeamReaderFake> => {
  const reader = createTeamReaderFake({ deltaLinks: { c1: 'one', c2: 'two' }, postsFrom: { one: [], two: [] }, ...seed });
  const channels = [
    { id: 'c1', name: 'General' },
    { id: 'c2', name: 'Planning' },
  ];
  await createSyncTeam({ ...depsOf(turnOn(files, day)), reader })({ team: { id: 'team', name: 'Leads' }, channels, dryRun: false, concurrency: 1 });
  return reader;
};

// Two posts of the first channel are given up; the post of the second one lands. The fourth run fails
// on nothing, so it keeps the cursors.
const afterFourRuns = async (): Promise<FilesFake> => {
  const files = createFilesFake();
  const seed = { posts: { c1: [post('a'), post('b')], c2: [post('c')] }, failPosts: ['a', 'b'] };
  for (let run = 0; run < 4; run += 1) await teamRun(files, 10, seed);
  return files;
};

const owed = (files: FilesFake): ReadonlyArray<string> => Object.keys((JSON.parse(files.written.get(TEAM_STATE) ?? '{}') as { readonly retry?: object }).retry ?? {});

describe('asking a channel again for a post given up', () => {
  it('reads only the channel of the post from its start, and only one time in a day', async () => {
    const files = await afterFourRuns();
    const seed = { posts: { c1: [post('a'), post('b')], c2: [post('c')] }, failPosts: ['a', 'b'] };

    const next = await teamRun(files, 11, seed);
    const later = await teamRun(files, 11, seed);

    expect(next.calls.filter((call) => call.endsWith(':fresh'))).toEqual(['postsDelta:c1:fresh']);
    expect(later.calls.filter((call) => call.endsWith(':fresh'))).toStrictEqual([]);
  });

  it('forgets a post that the channel no longer holds, and keeps the one that it still holds', async () => {
    const files = await afterFourRuns();

    await teamRun(files, 11, { posts: { c1: [post('a')], c2: [post('c')] }, failPosts: ['a'] });

    expect(owed(files)).toEqual(['a']);
  });

  it('does not read the channel again on a later day when the last such post is gone', async () => {
    const files = await afterFourRuns();
    await teamRun(files, 11, { posts: { c1: [], c2: [post('c')] } });

    const after = await teamRun(files, 12, { posts: { c1: [], c2: [post('c')] } });

    expect(owed(files)).toStrictEqual([]);
    expect(after.calls.filter((call) => call.endsWith(':fresh'))).toStrictEqual([]);
  });
});

describe('a post that failed fewer than three times', () => {
  it('is read on from the cursor, which still names it, and not from the start of the channel', async () => {
    const files = createFilesFake();
    await teamRun(files, 10, { posts: { c1: [], c2: [] } });
    const seed = { postsFrom: { one: [post('a')], two: [] }, failPosts: ['a'] };
    await teamRun(files, 10, seed);

    const next = await teamRun(files, 11, seed);

    expect(next.calls.filter((call) => call.startsWith('postsDelta:c1'))).toEqual(['postsDelta:c1:one']);
    expect(owed(files)).toEqual(['a']);
  });
});

describe('asking a channel again that has no cursor yet', () => {
  it('reads it from its start one time in the run, not two', async () => {
    const files = createFilesFake();
    const seed = { posts: { c1: [post('a')] }, failPosts: ['a'] };
    for (let run = 0; run < 3; run += 1) await teamRun(files, 10, seed);

    const next = await teamRun(files, 11, seed);

    expect(next.calls.filter((call) => call.startsWith('postsDelta:c1'))).toEqual(['postsDelta:c1:fresh']);
  });
});
