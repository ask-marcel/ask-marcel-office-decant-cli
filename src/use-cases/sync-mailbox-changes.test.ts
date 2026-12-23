import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { MailFolder } from '../domain/mail-folder.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { emptyMailboxState, serializeMailboxState, withConversation, withRetry, withThread } from '../domain/mail-state.ts';
import type { MailboxState, ThreadRecord } from '../domain/mail-state.ts';
import type { MessageRecord } from '../domain/message-record.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { StepError } from './ports/step-error.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { RenderThreadInput, RenderThreadOutcome } from './render-thread.ts';
import { createSyncMailbox } from './sync-mailbox.ts';

const STATE_PATH = 'kb/Mailbox/.sync-state.json';
const NOTE = 'threads/2026-05-12-thread-1/contrat-contoso.md';

const inbox: MailFolder = { id: 'AAMk-inbox', name: 'Inbox', childCount: 0, itemCount: 5 };
const archive: MailFolder = { id: 'AAMk-archive', name: 'Archive', childCount: 0, itemCount: 5 };

const message = (over: Partial<MailMessage> = {}): MailMessage => ({
  id: 'm1',
  conversationId: 'conv-1',
  subject: 'Contrat Contoso',
  received: '2026-05-12T09:31:00Z',
  hasAttachments: false,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
  folderId: 'AAMk-inbox',
  flag: 'notFlagged',
  importance: 'normal',
  categories: [],
  ...over,
});

const recorded = (over: Partial<MessageRecord> = {}): MessageRecord => ({
  id: 'm1',
  received: '2026-05-12T09:31:00Z',
  subject: 'Contrat Contoso',
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  cc: [],
  folderId: 'AAMk-inbox',
  flag: 'notFlagged',
  importance: 'normal',
  categories: [],
  folder: 'Inbox',
  draft: false,
  internetMessageId: '',
  preview: '',
  attachments: [],
  linked: [],
  ...over,
});

const record = (messages: ReadonlyArray<MessageRecord>): ThreadRecord => ({
  folder: '2026-05-12-thread-1',
  conversationIds: ['conv-1'],
  file: NOTE,
  messageIds: messages.map((held) => held.id),
  lastMessage: messages.at(-1)?.received ?? '',
  attachments: [],
  inlineImages: [],
  subject: 'Contrat Contoso',
  messages,
});

const filed = (messages: ReadonlyArray<MessageRecord>): MailboxState =>
  withThread(withConversation(emptyMailboxState(), 'conv-1', { threadId: 'thread-1', root: '<root@example.com>' }), 'thread-1', record(messages));

const writes = (messages: ReadonlyArray<MessageRecord>): RenderThreadOutcome => ({
  kind: 'rendered',
  thread: { record: record(messages), linked: {}, attachments: {}, filesSkipped: [], filesFailed: [] },
});

type Seeds = {
  readonly state?: MailboxState;
  readonly reader: MailReaderSeed;
  readonly outcome?: RenderThreadOutcome;
  readonly fails?: boolean;
  readonly dryRun?: boolean;
  readonly texts?: Readonly<Record<string, string>>;
  // The change file refuses each row, as a full disk does.
  readonly refuseRows?: boolean;
};

type Synced = {
  readonly changes: ReadonlyArray<Change>;
  readonly inputs: ReadonlyArray<RenderThreadInput>;
  readonly result: Awaited<ReturnType<ReturnType<typeof createSyncMailbox>>>;
  // The state file as it was when each row was recorded, and at the end.
  readonly stateAtRecord: ReadonlyArray<string | undefined>;
  readonly stateAfter: string | undefined;
};

const changesOf = async (seeds: Seeds): Promise<Synced> => {
  const inputs: RenderThreadInput[] = [];
  const changes: Change[] = [];
  const stateAtRecord: Array<string | undefined> = [];
  const state: Readonly<Record<string, string>> = seeds.state === undefined ? {} : { [STATE_PATH]: serializeMailboxState(seeds.state) };
  const files = createFilesFake({ texts: { ...state, ...seeds.texts } });
  const syncMailbox = createSyncMailbox({
    reader: createMailReaderFake(seeds.reader),
    files,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake('2026-11-17T09:00:02.123Z'),
    kbRoot: 'kb',
    timezone: 'UTC',
    renderThread: async (input) => {
      inputs.push(input);
      if (seeds.fails === true) return err({ kind: 'permanent' as const, message: 'thread refused' });
      return ok(seeds.outcome ?? writes([recorded()]));
    },
  });
  const recordChanges = async (rows: ReadonlyArray<Change>): Promise<Result<void, StepError>> => {
    stateAtRecord.push(files.written.get(STATE_PATH));
    if (seeds.refuseRows === true) return err({ step: 'recordChanges', cause: 'write-failed', message: 'disk full' });
    changes.push(...rows);
    return ok(undefined);
  };
  const result = await syncMailbox({ maxBytes: 1024, concurrency: 1, dryRun: seeds.dryRun ?? false, recordChanges });
  return { changes, inputs, result, stateAtRecord, stateAfter: files.written.get(STATE_PATH) };
};

const swept = (messages: ReadonlyArray<MailMessage>, folders: ReadonlyArray<MailFolder> = [inbox]): MailReaderSeed => ({
  folders,
  pages: [{ messages, skipped: 0, deltaLink: 'c1' }],
  own: ['Me@Example.com'],
});

const fromMe = { name: 'Me', address: 'me@example.com' };

describe('the rows the mailbox gives for the change file', () => {
  it('a new thread with a mail from a colleague is added, with each of its mails new, by another person, at the time the newest arrived', async () => {
    const { changes, inputs } = await changesOf({ reader: swept([message()]) });
    const key = inputs[0]?.threadId ?? '';
    expect(changes).toEqual([
      {
        sourceKind: 'mailbox',
        source: 'Mailbox',
        key,
        kind: 'added',
        what: ['new_message'],
        who: 'other',
        when: '2026-05-12T09:31:00Z',
        path: `Mailbox/${NOTE}`,
        threadId: key,
        newMessageIds: ['m1'],
        removedMessageIds: [],
        folder: 'Inbox',
        previousFolder: null,
      },
    ]);
  });

  it('your reply in a known thread updates it as a new mail by you, whatever the case of your address', async () => {
    const reply = { id: 'm2', received: '2026-05-13T10:00:00Z', from: fromMe };
    const { changes } = await changesOf({
      state: filed([recorded()]),
      reader: swept([message(), message(reply)]),
      outcome: writes([recorded(), recorded(reply)]),
    });
    expect(changes).toEqual([expect.objectContaining({ key: 'thread-1', kind: 'updated', what: ['new_message'], who: 'me', when: '2026-05-13T10:00:00Z', newMessageIds: ['m2'] })]);
  });

  it('your reply and a reply of a colleague in the same run update the thread as changed by another person', async () => {
    const mine = { id: 'm2', received: '2026-05-13T10:00:00Z', from: fromMe };
    const theirs = { id: 'm3', received: '2026-05-13T11:00:00Z' };
    const { changes } = await changesOf({
      state: filed([recorded()]),
      reader: swept([message(), message(mine), message(theirs)]),
      outcome: writes([recorded(), recorded(mine), recorded(theirs)]),
    });
    expect(changes).toEqual([expect.objectContaining({ who: 'other', when: '2026-05-13T11:00:00Z', newMessageIds: ['m2', 'm3'] })]);
  });

  // Graph gives a mail a new id when it moves to another folder; its Message-ID stays.
  // A move is a row of the mail, keyed by its Message-ID, and the thread gives no row of its own when
  // nothing else changed: each change comes one time.
  it('a mail moved from Inbox to Archive gives one moved row keyed by its Message-ID, with the folder before and after, and no row for the thread', async () => {
    const before = recorded({ internetMessageId: '<contrat@example.com>' });
    const after = recorded({ id: 'm1-archived', folderId: 'AAMk-archive', folder: 'Archive', internetMessageId: '<contrat@example.com>', modified: '2026-05-13T08:00:00Z' });
    const { changes } = await changesOf({
      state: filed([before]),
      reader: swept(
        [message({ id: 'm1', isDeleted: true }), message({ id: 'm1-archived', folderId: 'AAMk-archive', internetMessageId: '<contrat@example.com>' })],
        [inbox, archive]
      ),
      outcome: writes([after]),
    });
    expect(changes).toEqual([
      {
        sourceKind: 'mailbox',
        source: 'Mailbox',
        key: '<contrat@example.com>',
        kind: 'moved',
        what: ['folder'],
        who: 'unknown',
        when: '2026-05-13T08:00:00Z',
        path: `Mailbox/${NOTE}`,
        threadId: 'thread-1',
        messageId: 'm1-archived',
        folder: 'Archive',
        previousFolder: 'Inbox',
      },
    ]);
  });

  it('a reply and a move in the same thread give a row for the thread with the reply, and a moved row for the mail', async () => {
    const key = '<contrat@example.com>';
    const reply = { id: 'm2', received: '2026-05-13T10:00:00Z' };
    const { changes } = await changesOf({
      state: filed([recorded({ internetMessageId: key })]),
      reader: swept([message({ id: 'm1', isDeleted: true }), message({ id: 'm1-archived', folderId: 'AAMk-archive', internetMessageId: key }), message(reply)], [inbox, archive]),
      outcome: writes([recorded({ id: 'm1-archived', folderId: 'AAMk-archive', folder: 'Archive', internetMessageId: key }), recorded(reply)]),
    });
    expect(changes).toEqual([
      expect.objectContaining({
        key: 'thread-1',
        kind: 'updated',
        what: ['new_message'],
        who: 'other',
        when: '2026-05-13T10:00:00Z',
        newMessageIds: ['m2'],
        removedMessageIds: [],
      }),
      expect.objectContaining({ key, kind: 'moved', what: ['folder'], threadId: 'thread-1', messageId: 'm1-archived', folder: 'Archive', previousFolder: 'Inbox' }),
    ]);
  });

  // A folder that gets a new name moves no mail: the thread says its folder changed, as before.
  it('a folder renamed at the source gives a folder change of the thread, and no moved row for its mails', async () => {
    const key = '<contrat@example.com>';
    const { changes } = await changesOf({
      state: { ...filed([recorded({ internetMessageId: key })]), folders: { 'AAMk-inbox': { name: 'Inbox', deltaLink: 'c0' } } },
      reader: { folders: [{ ...inbox, name: 'Received' }], pages: [{ messages: [], skipped: 0, deltaLink: 'c1' }] },
      outcome: writes([recorded({ internetMessageId: key, folder: 'Received' })]),
    });
    expect(changes).toEqual([expect.objectContaining({ key: 'thread-1', kind: 'moved', what: ['folder'], folder: 'Received', previousFolder: 'Inbox' })]);
  });

  // A mail you send to yourself has two copies with one Message-ID, one in each folder. Neither moved.
  describe('two copies of one mail', () => {
    const key = '<self@example.com>';
    const sentCopy = { id: 'sent-1', folderId: 'AAMk-sent', folder: 'Sent Items', internetMessageId: key, from: fromMe };
    const inboxCopy = { id: 'inbox-1', received: '2026-05-12T09:32:00Z', internetMessageId: key, from: fromMe };
    const sentItems: MailFolder = { id: 'AAMk-sent', name: 'Sent Items', childCount: 0, itemCount: 5 };

    it('a mail you sent to yourself has a copy in Sent Items and one in Inbox, and a reply gives the row of the thread only, with no moved row', async () => {
      const reply = { id: 'm3', received: '2026-05-13T10:00:00Z' };
      const { changes } = await changesOf({
        state: filed([recorded(sentCopy), recorded(inboxCopy)]),
        reader: swept([message(reply)], [inbox, sentItems]),
        outcome: writes([recorded(sentCopy), recorded(inboxCopy), recorded(reply)]),
      });
      expect(changes).toEqual([expect.objectContaining({ key: 'thread-1', kind: 'updated', what: ['new_message'], newMessageIds: ['m3'] })]);
    });

    it('of two copies of one mail, the copy moved from Inbox to Archive gives one moved row from Inbox, and the copy in Sent Items gives none', async () => {
      const archived = { ...inboxCopy, id: 'inbox-1-archived', folderId: 'AAMk-archive', folder: 'Archive' };
      const { changes } = await changesOf({
        state: filed([recorded(sentCopy), recorded(inboxCopy)]),
        reader: swept(
          [message({ id: 'inbox-1', isDeleted: true }), message({ id: 'inbox-1-archived', folderId: 'AAMk-archive', internetMessageId: key })],
          [inbox, archive, sentItems]
        ),
        outcome: writes([recorded(sentCopy), recorded(archived)]),
      });
      expect(changes).toEqual([expect.objectContaining({ key, kind: 'moved', messageId: 'inbox-1-archived', folder: 'Archive', previousFolder: 'Inbox' })]);
    });
  });

  // Only the Message-ID pairs a mail under a new Graph id: with none, the move is a mail gone and a mail new.
  it('a mail with no Message-ID moved to Archive gives one new id and one removed id, and no moved row', async () => {
    const { changes } = await changesOf({
      state: filed([recorded()]),
      reader: swept([message({ id: 'm1', isDeleted: true }), message({ id: 'm1-archived', folderId: 'AAMk-archive' })], [inbox, archive]),
      outcome: writes([recorded({ id: 'm1-archived', folderId: 'AAMk-archive', folder: 'Archive' })]),
    });
    expect(changes).toEqual([expect.objectContaining({ key: 'thread-1', newMessageIds: ['m1-archived'], removedMessageIds: ['m1'] })]);
  });

  it('a mail deleted and a reply in the same write give one new id and one removed id, and no moved row', async () => {
    const reply = { id: 'm2', received: '2026-05-13T10:00:00Z', internetMessageId: '<reply@example.com>' };
    const { changes } = await changesOf({
      state: filed([recorded({ internetMessageId: '<first@example.com>' })]),
      reader: swept([message({ id: 'm1', isDeleted: true }), message(reply)]),
      outcome: writes([recorded(reply)]),
    });
    expect(changes).toEqual([expect.objectContaining({ key: 'thread-1', what: ['new_message', 'removed_message'], newMessageIds: ['m2'], removedMessageIds: ['m1'] })]);
  });

  it('a mail read since the last run writes its thread again and updates it as read, by nobody known, at the time Graph last changed the mail', async () => {
    const { changes, inputs } = await changesOf({
      state: filed([recorded({ isRead: false, modified: '2026-05-12T09:31:00Z' })]),
      reader: swept([message({ isRead: true, modified: '2026-05-12T14:20:00Z' })]),
      outcome: writes([recorded({ isRead: true, modified: '2026-05-12T14:20:00Z' })]),
    });
    expect(inputs).toHaveLength(1);
    expect(changes).toEqual([
      {
        sourceKind: 'mailbox',
        source: 'Mailbox',
        key: 'thread-1',
        kind: 'updated',
        what: ['read'],
        who: 'unknown',
        when: '2026-05-12T14:20:00Z',
        path: `Mailbox/${NOTE}`,
        threadId: 'thread-1',
        newMessageIds: [],
        removedMessageIds: [],
        folder: 'Inbox',
        previousFolder: null,
      },
    ]);
  });

  // A draft keeps its id while you write it: only the time Graph last changed it tells the edit.
  it('a draft you edited writes its thread again and updates it as a new draft body, by you, at the time of the edit', async () => {
    const draft = { draft: true, from: fromMe, isRead: true };
    const { changes, inputs } = await changesOf({
      state: filed([recorded({ ...draft, modified: '2026-05-12T09:40:00Z' })]),
      reader: swept([message({ isDraft: true, from: fromMe, isRead: true, modified: '2026-05-12T10:05:00Z' })]),
      outcome: writes([recorded({ ...draft, modified: '2026-05-12T10:05:00Z' })]),
    });
    expect(inputs).toHaveLength(1);
    expect(changes).toEqual([expect.objectContaining({ key: 'thread-1', kind: 'updated', what: ['draft_body'], who: 'me', when: '2026-05-12T10:05:00Z' })]);
  });

  // Graph changes the time of a mail for reasons ask-marcel-office-sync does not show, so only a draft is written
  // again for it.
  it('a mail that is not a draft, with only a new change time, is not written again', async () => {
    const { changes, inputs } = await changesOf({
      state: filed([recorded({ isRead: true, modified: '2026-05-12T09:40:00Z' })]),
      reader: swept([message({ isRead: true, modified: '2026-05-12T10:05:00Z' })]),
    });
    expect(inputs).toHaveLength(0);
    expect(changes).toStrictEqual([]);
  });

  // A state from before this version has no read state and no change time: nothing tells what changed,
  // so the first run writes no thread again for them, and a later write fills them in.
  it('the first run after the upgrade writes no thread again for a read state or a change time it did not keep, and a new mail gives only its new mail', async () => {
    const old = [recorded(), recorded({ id: 'm2', received: '2026-05-12T10:00:00Z', draft: true, from: fromMe })];
    const now = [
      message({ isRead: false, modified: '2026-05-12T09:35:00Z' }),
      message({ id: 'm2', received: '2026-05-12T10:00:00Z', isDraft: true, from: fromMe, isRead: true, modified: '2026-05-12T10:01:00Z' }),
    ];
    const quiet = await changesOf({ state: filed(old), reader: swept(now) });
    expect(quiet.inputs).toHaveLength(0);
    expect(quiet.changes).toStrictEqual([]);

    const reply = { id: 'm3', received: '2026-05-13T09:00:00Z' };
    const after = [recorded({ isRead: false, modified: '2026-05-12T09:35:00Z' }), recorded({ ...old[1], isRead: true, modified: '2026-05-12T10:01:00Z' }), recorded(reply)];
    const { changes } = await changesOf({ state: filed(old), reader: swept([...now, message(reply)]), outcome: writes(after) });
    expect(changes).toEqual([expect.objectContaining({ kind: 'updated', what: ['new_message'], newMessageIds: ['m3'] })]);
  });

  // The notes keep the quoted part of each mail now, so a thread written by an older ask-marcel-office-sync is written
  // again one time, with no new mail. Its mails and their marks are the same, so it is no news.
  it('a thread written in an older form is written again one time with no row, and the run after writes nothing', async () => {
    const older: MailboxState = { ...filed([recorded()]), threads: { 'thread-1': record([recorded()]) } };
    const first = await changesOf({ state: older, reader: swept([]) });
    expect(first.inputs.map((input) => input.threadId)).toEqual(['thread-1']);
    expect(first.changes).toStrictEqual([]);

    const second = await changesOf({ texts: { [STATE_PATH]: first.stateAfter ?? '' }, reader: swept([]) });
    expect(second.inputs).toHaveLength(0);
  });

  it('a mail deleted from a thread that keeps another updates the thread with the id of the mail gone', async () => {
    const second = { id: 'm2', received: '2026-05-13T10:00:00Z' };
    const { changes } = await changesOf({
      state: filed([recorded(), recorded(second)]),
      reader: swept([message({ id: 'm2', isDeleted: true })]),
      outcome: writes([recorded()]),
    });
    expect(changes).toEqual([expect.objectContaining({ kind: 'updated', what: ['removed_message'], who: 'unknown', newMessageIds: [], removedMessageIds: ['m2'] })]);
    expect(changes?.[0]?.when).toBeUndefined();
  });

  it('a flag, a category and an importance put on a mail update the thread, by nobody known', async () => {
    const marks = { flag: 'flagged', categories: ['Blue category'], importance: 'high' };
    const { changes } = await changesOf({ state: filed([recorded()]), reader: swept([message(marks)]), outcome: writes([recorded(marks)]) });
    expect(changes).toEqual([expect.objectContaining({ kind: 'updated', what: ['flag', 'category', 'importance'], who: 'unknown', newMessageIds: [], removedMessageIds: [] })]);
  });

  it('a thread whose last mail is gone is removed, with the note it had and where the note went under the archive', async () => {
    const { changes } = await changesOf({
      state: filed([recorded()]),
      reader: swept([message({ isDeleted: true })]),
      outcome: { kind: 'empty' },
      texts: { [`kb/Mailbox/${NOTE}`]: '# Contrat Contoso\n' },
    });
    expect(changes).toEqual([
      {
        sourceKind: 'mailbox',
        source: 'Mailbox',
        key: 'thread-1',
        kind: 'removed',
        what: ['removed_message'],
        who: 'unknown',
        path: `Mailbox/${NOTE}`,
        archivePath: `_archive/2026-11-17/Mailbox/${NOTE}`,
        threadId: 'thread-1',
        newMessageIds: [],
        removedMessageIds: ['m1'],
        folder: 'Inbox',
        previousFolder: null,
      },
    ]);
  });

  it('a thread that could not be written gives no row, and a dry run gives none', async () => {
    expect((await changesOf({ reader: swept([message()]), fails: true })).changes).toStrictEqual([]);
    expect((await changesOf({ reader: swept([message()]), dryRun: true })).changes).toStrictEqual([]);
  });

  it('a thread written again with nothing changed in its mails gives no row', async () => {
    const owed = withRetry(filed([recorded()]), 'thread-1', { attempts: 1, reason: 'a file was throttled' });
    const { changes, inputs } = await changesOf({ state: owed, reader: swept([]), outcome: writes([recorded()]) });
    expect(inputs).toHaveLength(1);
    expect(changes).toStrictEqual([]);
  });
});

const threadsIn = (state: string | undefined): Readonly<Record<string, unknown>> => (JSON.parse(state ?? '{}') as { threads?: Record<string, unknown> }).threads ?? {};

const pendingIn = (state: string | undefined): ReadonlyArray<string> => (JSON.parse(state ?? '{}') as { pending?: ReadonlyArray<string> }).pending ?? [];

describe('the rows of the mailbox on disk before its state', () => {
  // A run killed between the two then gives the row again, where the other order would lose it.
  it('the row of a new thread is recorded while the state file does not yet hold the thread, and the state holds it after', async () => {
    const { changes, stateAtRecord, stateAfter, inputs } = await changesOf({ reader: swept([message()]) });
    const key = inputs[0]?.threadId ?? '';
    expect(changes).toEqual([expect.objectContaining({ key, kind: 'added' })]);
    expect(stateAtRecord).toHaveLength(1);
    expect(threadsIn(stateAtRecord[0])[key]).toBeUndefined();
    expect(threadsIn(stateAfter)[key]).toBeDefined();
  });

  it('a row that cannot be written stops the mailbox before its thread is saved, and the thread stays in the queue', async () => {
    const { result, stateAfter, inputs } = await changesOf({ reader: swept([message()]), refuseRows: true });
    const key = inputs[0]?.threadId ?? '';
    expect(result).toEqual(err({ step: 'recordChanges', cause: 'write-failed', message: 'disk full' }));
    expect(threadsIn(stateAfter)[key]).toBeUndefined();
    expect(pendingIn(stateAfter)).toEqual([key]);
  });
});
