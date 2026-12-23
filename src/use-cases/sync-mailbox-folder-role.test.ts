import { describe, expect, it } from 'bun:test';
import type { MailFolder } from '../domain/mail-folder.ts';
import { emptyMailboxState, serializeMailboxState, withFolderCursor, withThread } from '../domain/mail-state.ts';
import type { MailboxState } from '../domain/mail-state.ts';
import { messageRecordOf } from '../domain/message-record.ts';
import { err } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createSyncMailbox } from './sync-mailbox.ts';

const STATE_PATH = 'kb/Mailbox/.sync-state.json';
const INDEX_PATH = 'kb/Mailbox/_meta/messages.jsonl';

const folder = (id: string, name: string, childCount = 0): MailFolder => ({ id, name, childCount, itemCount: 1 });

// A German mailbox: the trash holds a folder with a folder in it, and the junk holds one.
const TOP = [folder('inbox', 'Posteingang'), folder('bin', 'Gelöschte Elemente', 1), folder('junk', 'Junk-E-Mail', 1)];
const CHILDREN = { bin: [folder('bin-old', 'Alt', 1)], 'bin-old': [folder('bin-older', 'Sehr alt')], junk: [folder('junk-ads', 'Werbung')] };
const FOLDERS = ['inbox', 'bin', 'bin-old', 'bin-older', 'junk', 'junk-ads'];
const WELL_KNOWN = { deleteditems: 'bin', junkemail: 'junk' };

// A store of an earlier version: one mail in each folder, each folder read to its end, no role known.
const stored = (): MailboxState => {
  const records = FOLDERS.map((folderId, at) =>
    messageRecordOf(
      { id: `m-${folderId}`, conversationId: 'c1', subject: 'Angebot', received: `2026-12-0${at + 1}T09:00:00Z`, hasAttachments: false, to: [], isDeleted: false, folderId },
      { folder: folderId, attachments: [], linked: [] }
    )
  );
  const thread = {
    folder: 'f',
    conversationIds: ['c1'],
    file: 'f/n.md',
    messageIds: FOLDERS.map((id) => `m-${id}`),
    lastMessage: '2026-12-06T09:00:00Z',
    attachments: [],
    inlineImages: [],
    messages: records,
  };
  return FOLDERS.reduce((state, id) => withFolderCursor(state, id, id, 'cursor-1'), withThread(emptyMailboxState(), 't1', thread));
};

type Synced = { readonly roles: ReadonlyArray<unknown>; readonly calls: ReadonlyArray<string>; readonly state: string };

const sync = async (state: string, seed: MailReaderSeed): Promise<Synced> => {
  const files = createFilesFake({ texts: { [STATE_PATH]: state } });
  const reader = createMailReaderFake({ folders: TOP, children: CHILDREN, pages: FOLDERS.map(() => ({ messages: [], skipped: 0, deltaLink: 'cursor-2' })), ...seed });
  const done = await createSyncMailbox({
    reader,
    files,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake('2026-12-06T10:00:00Z'),
    kbRoot: 'kb',
    timezone: 'UTC',
    renderThread: async () => err({ kind: 'permanent', message: 'no thread to render' }),
  })({ maxBytes: 1024, concurrency: 1, dryRun: false });
  expect(done.ok).toBe(true);
  const lines = (files.written.get(INDEX_PATH) ?? '').trim().split('\n');
  return { roles: lines.map((line) => JSON.parse(line).folder_role), calls: reader.calls, state: files.written.get(STATE_PATH) ?? '' };
};

const ROLES = ['', 'deleted', 'deleted', 'deleted', 'junk', 'junk'];

describe('the role of each folder in the message index', () => {
  it('comes with the first update of an existing store, which reads no mail again', async () => {
    const synced = await sync(serializeMailboxState(stored()), { wellKnown: WELL_KNOWN });

    expect(synced.roles).toEqual(ROLES);
    expect(synced.calls.filter((call) => /:m-/.test(call))).toStrictEqual([]);
  });

  it('follows a folder that the person takes out of the trash', async () => {
    const first = await sync(serializeMailboxState(stored()), { wellKnown: WELL_KNOWN });
    const second = await sync(first.state, { folders: [...TOP, folder('bin-old', 'Alt', 1)], children: { 'bin-old': [folder('bin-older', 'Sehr alt')], junk: CHILDREN.junk } });

    expect(second.roles).toEqual(['', 'deleted', '', '', 'junk', 'junk']);
  });

  it('is left out when a well-known folder could not be read, and never said to be none', async () => {
    const synced = await sync(serializeMailboxState(stored()), { wellKnown: { ...WELL_KNOWN, deleteditems: { kind: 'permanent', status: 403, message: 'forbidden' } } });

    expect(synced.roles).toEqual(FOLDERS.map(() => undefined));
  });
});
