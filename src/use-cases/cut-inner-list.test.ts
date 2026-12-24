import { describe, expect, it } from 'bun:test';
import type { ChannelPost } from '../domain/channel-post.ts';
import type { TodoTask } from '../domain/todo-task.ts';
import type { UnreadPart } from '../domain/unread-part.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import { createLastTries } from './last-tries.ts';
import type { SourceRun } from './sync-site.ts';
import { createSyncTeam } from './sync-team.ts';
import { createSyncTodo } from './sync-todo.ts';
import type { SyncTodoDeps } from './sync-todo.ts';

// A post whose replies, or a task whose steps, do not all come costs itself, and nothing beside it.
const GONE: UnreadPart = { reason: 'not found', busy: false };
const BUSY: UnreadPart = { reason: 'TooManyRequests', busy: true };

const IDS = ['a', 'b', 'c', 'd', 'e'];
const CHANNEL = { id: 'channel-1', name: 'General' };
const TEAM_ROOT = 'kb/Teams/Northwind';

const deps = (files: FilesFake, day: string): Omit<SyncTodoDeps, 'reader'> => ({
  files,
  clock: createClockFake(`2026-09-${day}T14:00:00Z`),
  logger: createLoggerFake(),
  progress: createProgressFake(),
  kbRoot: 'kb',
});

const post = (id: string, unread?: UnreadPart): ChannelPost => ({
  ...{ id, subject: `Post ${id}`, author: 'Jane Doe', created: '2026-09-01T09:00:00Z', lastModified: '2026-09-01T09:00:00Z', deleted: false, webUrl: '', preview: '' },
  ...(unread === undefined ? { messages: [{ id, modified: '', edited: '', deleted: false, writerId: 'jane' }] } : { unread }),
});

type Team = { readonly run: SourceRun; readonly calls: ReadonlyArray<string> };

const syncPosts = async (files: FilesFake, posts: ReadonlyArray<ChannelPost>, day = '11'): Promise<Team> => {
  const reader = createTeamReaderFake({ posts: { [CHANNEL.id]: posts }, deltaLinks: { [CHANNEL.id]: 'cursor-2' } });
  const syncTeam = createSyncTeam({ ...deps(files, day), reader, timezone: 'UTC', lastTries: createLastTries(async (work) => work()) });
  const done = await syncTeam({ team: { id: 'team-1', name: 'Northwind' }, channels: [CHANNEL], dryRun: false, concurrency: 1 });
  if (!done.ok) throw new Error(done.error.message);
  return { run: done.value, calls: reader.calls };
};

const cursorIn = (files: FilesFake): unknown =>
  (JSON.parse(files.written.get(`${TEAM_ROOT}/.sync-state.json`) ?? '{}') as { channels: Record<string, { deltaLink?: string }> }).channels[CHANNEL.id]?.deltaLink;

const notesIn = (files: FilesFake, root: string): number => [...files.written.keys()].filter((path) => path.startsWith(root) && /\/(?:Post|Task) [a-e]\.md$/.test(path)).length;

describe('a post whose replies do not all come', () => {
  const posts = (unread?: UnreadPart): ReadonlyArray<ChannelPost> => IDS.map((id) => post(id, id === 'c' ? unread : undefined));

  it('is named as failed and asked for again, the others are filed, and it comes when its replies do', async () => {
    const files = createFilesFake();

    const { run, calls } = await syncPosts(files, posts(GONE));

    expect(run.summary).toMatchObject({ converted: 4, failed: 1 });
    expect(run.notes.failed).toEqual([{ path: 'General/Post c', reason: 'some of its replies could not be read: not found' }]);
    expect(calls).not.toContain('postMarkdown:c');
    expect(cursorIn(files)).toBeUndefined();

    const next = await syncPosts(files, posts());

    expect(next.run.summary).toMatchObject({ converted: 1, failed: 0 });
    expect(notesIn(files, TEAM_ROOT)).toBe(5);
    expect(cursorIn(files)).toBe('cursor-2');
  });

  it('is given up on by the third run, which lets the channel go on, and asked for once a day after that', async () => {
    const files = createFilesFake();
    await syncPosts(files, posts(GONE));
    await syncPosts(files, posts(GONE));

    const third = await syncPosts(files, posts(GONE));
    expect(third.run.notes.gaveUp).toHaveLength(1);
    await syncPosts(files, [], '12');
    const later = await syncPosts(files, posts(), '13');

    expect(later.run.summary).toMatchObject({ converted: 1, failed: 0 });
    expect(notesIn(files, TEAM_ROOT)).toBe(5);
  });

  it('busy says so for the tries that all sources share', async () => {
    const files = createFilesFake();
    const all = IDS.map((id) => post(id, BUSY));
    for (let tried = 0; tried < 3; tried += 1) await syncPosts(files, all);

    const { run } = await syncPosts(files, all, '12');

    expect(run.summary.failed).toBe(3);
  });

  it('keeps the note it has', async () => {
    const files = createFilesFake();
    await syncPosts(files, [post('a')]);

    const { run } = await syncPosts(files, [{ ...post('a', GONE), lastModified: '2026-09-02T09:00:00Z' }]);

    expect(run.summary).toMatchObject({ converted: 0, archived: 0, failed: 1 });
    expect(notesIn(files, TEAM_ROOT)).toBe(1);
  });
});

describe('a task whose steps do not all come', () => {
  const task = (id: string, unread?: UnreadPart): TodoTask => ({
    ...{ id, title: `Task ${id}`, status: 'notStarted', importance: 'normal', notes: '', created: '', lastModified: '2026-09-08T16:20:11Z', due: '', completed: '' },
    ...{ categories: [], steps: [], links: [], ...(unread === undefined ? {} : { unread }) },
  });

  const syncTasks = async (files: FilesFake, unread?: UnreadPart): Promise<SourceRun> => {
    const tasks = IDS.map((id) => task(id, id === 'c' ? unread : undefined));
    const done = await createSyncTodo({ ...deps(files, '11'), reader: createTodoReaderFake({ tasks: { 'list-1': tasks } }) })({
      ...{ list: { id: 'list-1', name: 'Tasks' }, dryRun: false, concurrency: 2 },
    });
    if (!done.ok) throw new Error(done.error.message);
    return done.value;
  };

  it('is named as failed and asked for again, the others are filed, and it comes when its steps do', async () => {
    const files = createFilesFake();

    const first = await syncTasks(files, GONE);
    expect(first.summary).toMatchObject({ converted: 4, failed: 1 });
    expect(first.notes.failed).toEqual([{ path: 'Task c', reason: 'some of its steps or links could not be read: not found' }]);

    expect((await syncTasks(files)).summary).toMatchObject({ converted: 1, failed: 0 });
    expect(notesIn(files, 'kb/To Do/Tasks/undated')).toBe(5);
  });
});
