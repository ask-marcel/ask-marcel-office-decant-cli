import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { emptyGroupState, serializeGroupState, withGroupThread } from '../domain/group-state.ts';
import type { GroupState } from '../domain/group-state.ts';
import type { GroupThread } from '../domain/group-thread.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import type { MessageRecord } from '../domain/message-record.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { threadIdOf } from '../domain/thread-id.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { StepError } from './ports/step-error.ts';
import type { RenderThreadOutcome } from './render-thread.ts';
import { createSyncGroup } from './sync-group.ts';

const GROUP = { id: '0d3b-group', name: 'Northwind Leadership Team', mail: 'NorthwindLeadershipTeam@example.com' };
const ROOT = 'Group inboxes/Northwind Leadership Team';
const STATE_PATH = `kb/${ROOT}/.sync-state.json`;
const NOTE = 'threads/2026-07-20-abc1234567-budget/budget.md';
const THREAD = 'AAQkAD-thread';
const KEY = threadIdOf(THREAD);

const thread = (over: Partial<GroupThread> = {}): GroupThread => ({ id: THREAD, topic: 'Budget', lastDelivered: '2026-07-20T10:45:14Z', hasAttachments: false, ...over });

// A post as a group inbox records it: no mail folder, flag, importance, category or Message-ID.
const post = (over: Partial<MessageRecord> = {}): MessageRecord => ({
  ...{ id: 'p1', received: '2026-07-20T10:45:14Z', subject: 'Budget', from: { name: 'Jane Doe', address: 'jane@example.com' }, to: [], cc: [] },
  ...{ folderId: '', flag: '', importance: '', categories: [], folder: '', draft: false, internetMessageId: '', preview: '', attachments: [], linked: [] },
  ...over,
});

const record = (posts: ReadonlyArray<MessageRecord>): ThreadRecord => ({
  ...{ folder: '2026-07-20-abc1234567-budget', conversationIds: [`${GROUP.id}|${THREAD}`], file: NOTE, attachments: [], inlineImages: [] },
  ...{ messageIds: posts.map((held) => held.id), lastMessage: posts.at(-1)?.received ?? '', messages: posts },
});

const filed = (posts: ReadonlyArray<MessageRecord>): GroupState => withGroupThread(emptyGroupState(GROUP.id, GROUP.name), THREAD, record(posts));

const writes = (posts: ReadonlyArray<MessageRecord>): RenderThreadOutcome => ({
  kind: 'rendered',
  thread: { record: record(posts), linked: {}, attachments: {}, filesSkipped: [], filesFailed: [] },
});

type Seeds = {
  readonly state?: GroupState;
  readonly listing?: ReadonlyArray<GroupThread>;
  readonly outcome?: RenderThreadOutcome;
  readonly dryRun?: boolean;
  readonly texts?: Readonly<Record<string, string>>;
  // The change file refuses each row, as a full disk does.
  readonly refuseRows?: boolean;
  // Graph refuses to say who is signed in.
  readonly ownerUnread?: boolean;
  // Each thread fails to render.
  readonly renderFails?: boolean;
  // No file moves under the archive.
  readonly moveFails?: boolean;
};

type Synced = {
  readonly changes: ReadonlyArray<Change>;
  readonly result: Awaited<ReturnType<ReturnType<typeof createSyncGroup>>>;
  // The state file as it was when each row was recorded, and at the end.
  readonly stateAtRecord: ReadonlyArray<string | undefined>;
  readonly stateAfter: string | undefined;
  readonly warnings: ReadonlyArray<{ readonly event: string; readonly meta?: unknown }>;
  // How many threads the run rendered.
  readonly rendered: number;
};

const changesOf = async (seeds: Seeds): Promise<Synced> => {
  const changes: Change[] = [];
  const stateAtRecord: Array<string | undefined> = [];
  const state: Readonly<Record<string, string>> = seeds.state === undefined ? {} : { [STATE_PATH]: serializeGroupState(seeds.state) };
  const files = createFilesFake({
    texts: { ...state, ...seeds.texts },
    ...(seeds.moveFails === true ? { failMoveWith: { kind: 'write-failed' as const, path: '', message: 'busy' } } : {}),
  });
  const logger = createLoggerFake();
  let rendered = 0;
  const syncGroup = createSyncGroup({
    reader: createGroupReaderFake({
      threads: { [GROUP.id]: seeds.listing ?? [thread()] },
      own: ['Me@Example.com'],
      ...(seeds.ownerUnread === true ? { failCalls: { ownAddresses: { kind: 'transient' as const, message: 'throttled' } } } : {}),
    }),
    files,
    logger,
    progress: createProgressFake(),
    clock: createClockFake('2026-11-17T09:00:02.123Z'),
    kbRoot: 'kb',
    renderThreadFor: () => async () => {
      rendered += 1;
      return seeds.renderFails === true ? err({ kind: 'permanent' as const, message: 'thread refused' }) : ok(seeds.outcome ?? writes([post()]));
    },
  });
  const recordChanges = async (rows: ReadonlyArray<Change>): Promise<Result<void, StepError>> => {
    stateAtRecord.push(files.written.get(STATE_PATH));
    if (seeds.refuseRows === true) return err({ step: 'recordChanges', cause: 'write-failed', message: 'disk full' });
    changes.push(...rows);
    return ok(undefined);
  };
  const result = await syncGroup({ group: GROUP, maxBytes: 1024, concurrency: 1, dryRun: seeds.dryRun ?? false, recordChanges });
  const warnings = logger.calls.filter((call) => call.level === 'warn');
  return { changes, result, stateAtRecord, stateAfter: files.written.get(STATE_PATH), warnings, rendered };
};

// The thread on record is no longer listed: the group lists only an older thread, already filed.
const GONE: Seeds = {
  state: filed([post()]),
  listing: [thread({ id: 'AAQkAD-other', lastDelivered: '2026-07-01T00:00:00Z' })],
  texts: { [`kb/${ROOT}/${NOTE}`]: '# Budget\n' },
};

const threadsIn = (state: string | undefined): Readonly<Record<string, unknown>> => (JSON.parse(state ?? '{}') as { threads?: Record<string, unknown> }).threads ?? {};

describe('the rows a group inbox gives for the change file', () => {
  it('a new thread with a post of a colleague is added, with the group id and no mail folder, by another person', async () => {
    const { changes } = await changesOf({});
    expect(changes).toEqual([
      {
        sourceKind: 'group',
        source: 'Northwind Leadership Team (group inbox)',
        key: KEY,
        kind: 'added',
        what: ['new_message'],
        who: 'other',
        when: '2026-07-20T10:45:14Z',
        path: `${ROOT}/${NOTE}`,
        threadId: KEY,
        groupId: GROUP.id,
        newMessageIds: ['p1'],
        removedMessageIds: [],
      },
    ]);
  });

  it('your post in a known thread updates it as a new message by you, whatever the case of your address', async () => {
    const mine = post({ id: 'p2', received: '2026-07-21T08:00:00Z', from: { name: 'Me', address: 'me@example.com' } });
    const { changes } = await changesOf({
      state: filed([post()]),
      listing: [thread({ lastDelivered: '2026-07-21T08:00:00Z' })],
      outcome: writes([post(), mine]),
    });
    expect(changes).toEqual([expect.objectContaining({ key: KEY, kind: 'updated', what: ['new_message'], who: 'me', when: '2026-07-21T08:00:00Z', newMessageIds: ['p2'] })]);
  });

  it('a thread the group no longer lists is removed, with the note it had and where the note went under the archive', async () => {
    const { changes } = await changesOf(GONE);
    expect(changes).toEqual([
      {
        sourceKind: 'group',
        source: 'Northwind Leadership Team (group inbox)',
        key: KEY,
        kind: 'removed',
        what: ['removed_message'],
        who: 'unknown',
        path: `${ROOT}/${NOTE}`,
        archivePath: `_archive/2026-11-17/${ROOT}/${NOTE}`,
        threadId: KEY,
        groupId: GROUP.id,
        newMessageIds: [],
        removedMessageIds: ['p1'],
      },
    ]);
  });

  it('a post of yours is taken as from another person when Graph does not say who you are, and the run goes on', async () => {
    const mine = post({ id: 'p2', received: '2026-07-21T08:00:00Z', from: { name: 'Me', address: 'me@example.com' } });
    const { changes, result, warnings } = await changesOf({
      state: filed([post()]),
      listing: [thread({ lastDelivered: '2026-07-21T08:00:00Z' })],
      outcome: writes([post(), mine]),
      ownerUnread: true,
    });
    expect(result.ok).toBe(true);
    expect(warnings).toEqual([expect.objectContaining({ event: 'group.owner-unread', meta: { cause: 'transient' } })]);
    expect(changes).toEqual([expect.objectContaining({ kind: 'updated', who: 'other', newMessageIds: ['p2'] })]);
  });

  it('a thread written again with the same posts gives no row', async () => {
    const { changes } = await changesOf({ state: filed([post()]), listing: [thread({ lastDelivered: '2026-07-21T08:00:00Z' })], outcome: writes([post()]) });
    expect(changes).toStrictEqual([]);
  });

  // The notes keep the quoted part of each post now, so a thread written by an older ask-marcel-office-sync is written
  // again one time, with no new post. Its posts are the same, so it is no news.
  it('a thread written in an older form is written again one time with no row, and the run after writes nothing', async () => {
    const older: GroupState = { ...filed([post()]), threads: { [THREAD]: record([post()]) } };
    const first = await changesOf({ state: older });
    expect(first.rendered).toBe(1);
    expect(first.changes).toStrictEqual([]);

    const second = await changesOf({ texts: { [STATE_PATH]: first.stateAfter ?? '' } });
    expect(second.rendered).toBe(0);
  });

  it('a thread gone whose note is not on disk is removed with no archive path', async () => {
    const { changes } = await changesOf({ ...GONE, texts: {} });
    expect(changes).toEqual([expect.objectContaining({ kind: 'removed', path: `${ROOT}/${NOTE}` })]);
    expect(changes[0]?.archivePath).toBeUndefined();
  });

  it('a thread gone whose note would not move aside gives no row, since the thread stays', async () => {
    const { changes } = await changesOf({ ...GONE, moveFails: true });
    expect(changes).toStrictEqual([]);
  });

  it('a thread that could not be written gives no row', async () => {
    const { changes } = await changesOf({ renderFails: true });
    expect(changes).toStrictEqual([]);
  });

  it('a dry run gives no row', async () => {
    expect((await changesOf({ dryRun: true })).changes).toStrictEqual([]);
  });
});

describe('the rows of a group inbox on disk before its state', () => {
  it('the row of a new thread is recorded while the state file does not yet hold the thread, and the state holds it after', async () => {
    const { changes, stateAtRecord, stateAfter } = await changesOf({});
    expect(changes).toEqual([expect.objectContaining({ key: KEY, kind: 'added' })]);
    expect(stateAtRecord).toHaveLength(1);
    expect(threadsIn(stateAtRecord[0])[THREAD]).toBeUndefined();
    expect(threadsIn(stateAfter)[THREAD]).toBeDefined();
  });

  it('the row of a thread gone is recorded while the state file still holds the thread', async () => {
    const { stateAtRecord, stateAfter } = await changesOf(GONE);
    expect(stateAtRecord).toHaveLength(1);
    expect(threadsIn(stateAtRecord[0])[THREAD]).toBeDefined();
    expect(threadsIn(stateAfter)[THREAD]).toBeUndefined();
  });

  it('a row that cannot be written stops the group inbox before its thread is saved', async () => {
    const { result, stateAfter } = await changesOf({ refuseRows: true });
    expect(result).toEqual(err({ step: 'recordChanges', cause: 'write-failed', message: 'disk full' }));
    expect(threadsIn(stateAfter)[THREAD]).toBeUndefined();
  });

  it('a row that cannot be written stops the group inbox before the next thread is written', async () => {
    const older = thread({ id: 'AAQkAD-older', lastDelivered: '2026-07-19T08:00:00Z' });
    const { rendered } = await changesOf({ listing: [thread(), older], refuseRows: true });
    expect(rendered).toBe(1);
  });

  it('a row of a thread gone that cannot be written stops the group inbox before the state lets the thread go', async () => {
    const { result, stateAfter } = await changesOf({ ...GONE, refuseRows: true });
    expect(result).toEqual(err({ step: 'recordChanges', cause: 'write-failed', message: 'disk full' }));
    expect(threadsIn(stateAfter)[THREAD]).toBeDefined();
  });
});
