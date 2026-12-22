import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createOpenChangeLog } from './change-log.ts';
import type { ChangeLog } from './change-log.ts';
import type { FilesError } from './ports/files.ts';

const STARTED = '2026-11-17T09:00:02.123Z';
const FILE = 'kb/_runs/2026-11-17T09-00-02.123Z/changes.jsonl';

const newThread: Change = {
  sourceKind: 'mailbox',
  source: 'Mailbox',
  key: 'a3f9c1e0d2',
  kind: 'added',
  what: ['new_message'],
  who: 'other',
  when: '2026-11-17T08:41:10Z',
  path: 'Mailbox/threads/2026-11-12-a3f9c1e0d2-budget/budget.md',
  threadId: 'a3f9c1e0d2',
  newMessageIds: ['m1'],
  removedMessageIds: [],
  folder: 'Inbox',
  previousFolder: null,
};

type Opened = {
  readonly log: ChangeLog;
  readonly appended: Map<string, string>;
  readonly removed: ReadonlyArray<string>;
  readonly logger: LoggerFake;
};

const open = (options: { dryRun?: boolean; folders?: ReadonlyArray<string>; failRemove?: boolean; failAppend?: boolean } = {}): Opened => {
  const appended = new Map<string, string>();
  const removed: string[] = [];
  const logger = createLoggerFake();
  const appendText = async (path: string, text: string): Promise<Result<void, FilesError>> => {
    if (options.failAppend === true) return err({ kind: 'write-failed', path, message: 'disk full' });
    appended.set(path, (appended.get(path) ?? '') + text);
    return ok(undefined);
  };
  const removeFolder = async (path: string): Promise<Result<void, FilesError>> => {
    if (options.failRemove === true) return err({ kind: 'write-failed', path, message: 'busy' });
    removed.push(path);
    return ok(undefined);
  };
  const files = createFilesFake({ directories: { 'kb/_runs': options.folders ?? [] } });
  const log = createOpenChangeLog({ appendText, files, removeFolder, logger, kbRoot: 'kb' })({ startedAt: STARTED, dryRun: options.dryRun ?? false });
  return { log, appended, removed, logger };
};

const linesOf = (appended: Map<string, string>): ReadonlyArray<unknown> =>
  (appended.get(FILE) ?? '')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as unknown);

describe('the file naming each item a run changed, written as the run goes', () => {
  it('a run whose mailbox recorded one new thread has one line under the folder of its start time, and closes with that path', async () => {
    const { log, appended } = open();
    expect(await log.record([newThread])).toEqual(ok(undefined));
    expect(await log.close(7)).toBe(FILE);
    expect(linesOf(appended)).toEqual([
      {
        run: STARTED,
        source_kind: 'mailbox',
        source: 'Mailbox',
        key: 'a3f9c1e0d2',
        kind: 'added',
        what: ['new_message'],
        who: 'other',
        when: '2026-11-17T08:41:10Z',
        path: 'Mailbox/threads/2026-11-12-a3f9c1e0d2-budget/budget.md',
        previous_path: null,
        archive_path: null,
        thread_id: 'a3f9c1e0d2',
        new_message_ids: ['m1'],
        removed_message_ids: [],
        folder: 'Inbox',
        previous_folder: null,
      },
    ]);
  });

  it('the rows of two sources come in the order they were recorded, one object a line, null for each common field a source does not give', async () => {
    const flagged: Change = { sourceKind: 'mailbox', source: 'Mailbox', key: 'b7', kind: 'updated', what: ['flag'], who: 'unknown' };
    const task: Change = { sourceKind: 'todo', source: 'Tasks', key: 't1', kind: 'removed', what: [], who: 'unknown', archivePath: '_archive/2026-11-17/Tasks/t1.md' };
    const { log, appended } = open();
    await log.record([flagged]);
    await log.record([task]);
    expect(appended.get(FILE)?.endsWith('\n')).toBe(true);
    expect(linesOf(appended)).toEqual([
      {
        run: STARTED,
        source_kind: 'mailbox',
        source: 'Mailbox',
        key: 'b7',
        kind: 'updated',
        what: ['flag'],
        who: 'unknown',
        when: null,
        path: null,
        previous_path: null,
        archive_path: null,
      },
      {
        run: STARTED,
        source_kind: 'todo',
        source: 'Tasks',
        key: 't1',
        kind: 'removed',
        what: [],
        who: 'unknown',
        when: null,
        path: null,
        previous_path: null,
        archive_path: '_archive/2026-11-17/Tasks/t1.md',
      },
    ]);
  });

  it('a row for a mail that moved names the mail by message_id, beside its thread and the two folders', async () => {
    const moved: Change = {
      sourceKind: 'mailbox',
      source: 'Mailbox',
      key: '<contrat@example.com>',
      kind: 'moved',
      what: ['folder'],
      who: 'unknown',
      when: '2026-05-13T08:00:00Z',
      threadId: 'a3f9c1e0d2',
      messageId: 'm1-archived',
      folder: 'Archive',
      previousFolder: 'Inbox',
    };
    const { log, appended } = open();
    await log.record([moved]);
    expect(linesOf(appended)).toEqual([
      {
        run: STARTED,
        source_kind: 'mailbox',
        source: 'Mailbox',
        key: '<contrat@example.com>',
        kind: 'moved',
        what: ['folder'],
        who: 'unknown',
        when: '2026-05-13T08:00:00Z',
        path: null,
        previous_path: null,
        archive_path: null,
        thread_id: 'a3f9c1e0d2',
        message_id: 'm1-archived',
        folder: 'Archive',
        previous_folder: 'Inbox',
      },
    ]);
  });

  it('a row of a group inbox names its group, and a row of a chat names its chat, its day and the messages edited', async () => {
    const group: Change = { sourceKind: 'group', source: 'Budget (group inbox)', key: 't1', kind: 'updated', what: ['new_message'], who: 'other', threadId: 't1', groupId: 'g1' };
    const chat: Change = {
      ...{ sourceKind: 'chats', source: 'Chats', key: '19:a@thread.v2/2026-11-13', kind: 'updated', what: ['content'], who: 'me' },
      ...{ chatId: '19:a@thread.v2', day: '2026-11-13', editedMessageIds: ['m1'] },
    };
    const { log, appended } = open();
    await log.record([group, chat]);
    const common = { run: STARTED, when: null, path: null, previous_path: null, archive_path: null };
    expect(linesOf(appended)).toEqual([
      { ...common, source_kind: 'group', source: 'Budget (group inbox)', key: 't1', kind: 'updated', what: ['new_message'], who: 'other', thread_id: 't1', group_id: 'g1' },
      {
        ...common,
        ...{ source_kind: 'chats', source: 'Chats', key: '19:a@thread.v2/2026-11-13', kind: 'updated', what: ['content'], who: 'me' },
        ...{ chat_id: '19:a@thread.v2', day: '2026-11-13', edited_message_ids: ['m1'] },
      },
    ]);
  });

  it('a row of a team names its team and its channel', async () => {
    const posted: Change = {
      sourceKind: 'team',
      source: 'Northwind Leadership',
      key: 'p1',
      kind: 'updated',
      what: ['reply'],
      who: 'other',
      teamId: 'team-1',
      channelId: '19:gen@thread.tacv2',
    };
    const { log, appended } = open();
    await log.record([posted]);
    expect(linesOf(appended)).toEqual([
      {
        ...{ run: STARTED, source_kind: 'team', source: 'Northwind Leadership', key: 'p1', kind: 'updated', what: ['reply'], who: 'other' },
        ...{ when: null, path: null, previous_path: null, archive_path: null, team_id: 'team-1', channel_id: '19:gen@thread.tacv2' },
      },
    ]);
  });

  it('a run in which no source recorded a row writes no file and closes with nothing', async () => {
    const { log, appended } = open();
    expect(await log.record([])).toEqual(ok(undefined));
    expect(await log.close(7)).toBeUndefined();
    expect(appended.size).toBe(0);
  });

  it('a dry run writes no file and deletes no folder', async () => {
    const { log, appended, removed } = open({ dryRun: true, folders: ['2026-11-01T09-00-00.000Z'] });
    expect(await log.record([newThread])).toEqual(ok(undefined));
    expect(await log.close(7)).toBeUndefined();
    expect(appended.size).toBe(0);
    expect(removed).toStrictEqual([]);
  });

  it('keeping 7 days, a run on 17 Nov deletes the folders started before 10 Nov at the same time, and leaves the rest and any folder that is not a run', async () => {
    const folders = ['2026-11-01T09-00-00.000Z', '2026-11-10T09-00-02.122Z', '2026-11-10T09-00-02.123Z', '2026-11-16T09-00-00.000Z', 'notes'];
    const { log, removed } = open({ folders });
    await log.record([newThread]);
    await log.close(7);
    expect(removed).toEqual(['kb/_runs/2026-11-01T09-00-00.000Z', 'kb/_runs/2026-11-10T09-00-02.122Z']);
  });

  it('a run that changed nothing still deletes the folders past the days kept', async () => {
    const { log, removed } = open({ folders: ['2026-11-01T09-00-00.000Z'] });
    expect(await log.close(7)).toBeUndefined();
    expect(removed).toEqual(['kb/_runs/2026-11-01T09-00-00.000Z']);
  });

  it('a folder that cannot be deleted is logged by its name, and the run still closes with its file', async () => {
    const { log, logger } = open({ folders: ['2026-11-01T09-00-00.000Z'], failRemove: true });
    await log.record([newThread]);
    expect(await log.close(7)).toBe(FILE);
    expect(logger.calls).toEqual([{ level: 'warn', event: 'runs.unremoved', meta: { run: '2026-11-01T09-00-00.000Z', cause: 'write-failed' } }]);
  });

  // The source stops before it saves its state, so the next run gives the row again.
  it('a row that cannot be written is refused with its cause, and the run closes with no path', async () => {
    const { log } = open({ failAppend: true });
    expect(await log.record([newThread])).toEqual(err({ step: 'recordChanges', cause: 'write-failed', message: 'disk full' }));
    expect(await log.close(7)).toBeUndefined();
  });
});
