import { describe, expect, it } from 'bun:test';
import { emptyCalendarState, serializeCalendarState } from '../domain/calendar-state.ts';
import type { MailFolder } from '../domain/mail-folder.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { emptyPlanState, serializePlanState } from '../domain/plan-state.ts';
import { err, ok } from '../domain/result.ts';
import { emptyTodoState, serializeTodoState } from '../domain/todo-state.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';
import type { RenderThread } from './render-thread.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import { createSyncMailbox } from './sync-mailbox.ts';

const prune = async (files: FilesFake): Promise<void> => {
  const run = createPrune({
    files,
    disk: createPruneDiskFake(files),
    logger: createLoggerFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () =>
      ok([
        { kind: 'todo', id: 'list-1', name: 'Tasks', lastRun: '', fileCount: 0 },
        { kind: 'plan', id: 'plan-1', name: 'Launch', lastRun: '', fileCount: 0 },
      ]),
    owesDelete: async () => undefined,
  });
  await run({ days: 7, dryRun: false, skip: [], keepFolders: [], keepList: new Set(), recordChanges: async () => ok(undefined) });
};

describe('a prune in the run that could not write the news of an old mail thread', () => {
  const inbox: MailFolder = { id: 'AAMk-inbox', name: 'Inbox', childCount: 0, itemCount: 2 };
  const mail = (id: string, received: string): MailMessage => ({
    id,
    conversationId: 'conv-1',
    subject: 'Budget 2027',
    received,
    hasAttachments: false,
    from: { name: 'Jane Doe', address: 'jane@example.com' },
    to: [],
    isDeleted: false,
    folderId: inbox.id,
    flag: 'notFlagged',
    importance: 'normal',
    categories: [],
  });
  const OLD = mail('m1', '2026-10-01T09:00:00Z');
  const REPLY = mail('m2', '2026-12-02T09:00:00Z');

  // The thread as the mailbox holds it, or refused while Microsoft is busy.
  const rendered = async (held: ReadonlyArray<MailMessage>, busy: boolean, { threadId, conversationIds }: Parameters<RenderThread>[0]): ReturnType<RenderThread> => {
    if (busy) return err({ kind: 'throttled', message: 'TooManyRequests' });
    const record = {
      folder: `2026-10-01-${threadId}-budget`,
      conversationIds,
      file: `threads/2026-10-01-${threadId}-budget/budget.md`,
      messageIds: held.map(({ id }) => id),
      lastMessage: held.at(-1)?.received ?? '',
      attachments: [],
      inlineImages: [],
      messages: [],
    };
    return ok({ kind: 'rendered', thread: { record, linked: {}, attachments: {}, filesSkipped: [], filesFailed: [] } });
  };

  const sync = async (files: FilesFake, brought: ReadonlyArray<MailMessage>, held: ReadonlyArray<MailMessage>, busy = false): Promise<void> => {
    const run = createSyncMailbox({
      reader: createMailReaderFake({ folders: [inbox], pages: [{ messages: brought, skipped: 0, deltaLink: 'cursor' }] }),
      files,
      logger: createLoggerFake(),
      progress: createProgressFake(),
      clock: createClockFake('2026-12-02T10:00:00Z'),
      kbRoot: 'kb',
      timezone: 'UTC',
      renderThread: async (input) => rendered(held, busy, input),
    });
    await run({ maxBytes: 1024, concurrency: 1, dryRun: false });
  };

  const heldIn = (files: FilesFake): ReadonlyArray<ReadonlyArray<string>> => {
    const state: { readonly threads: Readonly<Record<string, { readonly messageIds: ReadonlyArray<string> }>> } = JSON.parse(
      files.written.get('kb/Mailbox/.sync-state.json') ?? '{}'
    );
    return Object.values(state.threads).map(({ messageIds }) => messageIds);
  };

  it('leaves the thread, and the next run writes the reply', async () => {
    const files = createFilesFake();
    await sync(files, [OLD], [OLD]);
    await sync(files, [REPLY], [OLD, REPLY], true);
    await prune(files);
    await sync(files, [], [OLD, REPLY]);

    expect(heldIn(files)).toEqual([['m1', 'm2']]);
  });

  it('deletes a thread that waits for nothing', async () => {
    const files = createFilesFake();
    await sync(files, [OLD], [OLD]);
    await prune(files);

    expect(heldIn(files)).toStrictEqual([]);
  });
});

describe('a prune of an old event with a file that could never be read', () => {
  it('deletes the event, and no later run asks for it or names it', async () => {
    const event = { file: 'kb/Calendar/2026-09-01/Budget.md', outputs: [], lastModified: '2026-09-01T09:00:00Z', subject: 'Budget' };
    const out = { attempts: 3, version: event.lastModified, name: 'Budget/Costs.xlsx', reason: 'cannot be read', asked: '2026-09-04' };
    const state = { ...emptyCalendarState(), events: { e1: event }, ages: { e1: { end: '2026-09-01T10:00:00Z' } }, retry: { e1: out }, deltaLink: 'cursor' };
    const files = createFilesFake({ texts: { 'kb/Calendar/.sync-state.json': serializeCalendarState(state), [event.file]: '# Budget' } });

    await prune(files);
    const reader = createCalendarReaderFake({ changes: [], deltaLink: 'cursor' });
    const sync = createSyncCalendar({
      reader,
      files,
      logger: createLoggerFake(),
      progress: createProgressFake(),
      clock: createClockFake('2026-12-03T10:00:00Z'),
      kbRoot: 'kb',
      timezone: 'UTC',
    });
    const after = await sync({ concurrency: 1, dryRun: false });

    expect(files.written.has(event.file)).toBe(false);
    expect(after.ok && [...after.value.notes.failed, ...after.value.notes.givenUp]).toStrictEqual([]);
    expect(reader.calls.filter((call) => call.includes('e1'))).toStrictEqual([]);
  });
});

describe('a prune of a To Do list and of a plan', () => {
  it('leaves a done task that is owed another try', async () => {
    const todo = { file: 'kb/To Do/Tasks/undated/Send.md', lastModified: '2025-11-02T08:00:00Z', title: 'Send', marks: { status: 'completed' } };
    const card = { ...todo, file: 'kb/Planner/Launch/Send.md', marks: { status: '100' }, fingerprint: 'f1' };
    const more = { ages: { t1: { completed: '2026-10-01' } }, retry: { t1: { attempts: 1, version: 'v2', name: 'Send', reason: 'write-failed: EBUSY' } } };
    const files = createFilesFake({
      texts: {
        'kb/To Do/Tasks/.sync-state.json': serializeTodoState({ ...emptyTodoState('list-1', 'Tasks'), tasks: { t1: todo }, ...more }),
        'kb/Planner/Launch/.sync-state.json': serializePlanState({ ...emptyPlanState({ id: 'plan-1', title: 'Launch', groupId: 'g1' }), tasks: { t1: card }, ...more }),
        [todo.file]: '# Send',
        [card.file]: '# Send',
      },
    });

    await prune(files);

    expect(files.written.has(todo.file)).toBe(true);
    expect(files.written.has(card.file)).toBe(true);
  });
});
