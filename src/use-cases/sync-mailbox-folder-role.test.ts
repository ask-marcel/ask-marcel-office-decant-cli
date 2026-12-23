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

// One message in Deleted Items names its id, so an empty one names none. A mail deleted during the sync
// that found it empty then sits in a folder that nobody knows to be the trash.
describe('the role of each folder while the id of Deleted Items is not known', () => {
  const NO_FIELD = FOLDERS.map(() => undefined);
  const before = (over: Partial<MailboxState>): string => serializeMailboxState({ ...stored(), ...over });

  it('is left out of every line, also of the junk, and comes with the first sync that learns the id', async () => {
    const first = await sync(before({}), { wellKnown: { junkemail: 'junk' } });
    const second = await sync(first.state, { wellKnown: { deleteditems: 'bin' } });

    expect(first.roles).toEqual(NO_FIELD);
    expect(second.roles).toEqual(ROLES);
  });

  it('is left out as long as Deleted Items holds folders only, on each sync', async () => {
    const first = await sync(before({}), { wellKnown: {} });
    const second = await sync(first.state, { wellKnown: {} });

    expect([first.roles, second.roles]).toEqual([NO_FIELD, NO_FIELD]);
  });

  it('is left out by a run that goes on with the queue of a stopped one, and comes with the sync after it', async () => {
    const resumed = await sync(before({ pending: ['t1'], wellKnown: { junkEmail: 'junk' }, folderRoles: { junk: 'junk' } }), { wellKnown: WELL_KNOWN });
    const after = await sync(resumed.state, { wellKnown: WELL_KNOWN });

    expect(resumed.calls.filter((call) => call.startsWith('wellKnownFolderId'))).toStrictEqual([]);
    expect(resumed.roles).toEqual(NO_FIELD);
    expect(after.roles).toEqual(ROLES);
  });

  it('is left out when a store that has roles loses the id, so a folder new in the trash is not said to have none', async () => {
    const held = { wellKnown: { junkEmail: 'junk' }, folderRoles: { bin: 'deleted', 'bin-old': 'deleted', junk: 'junk', 'junk-ads': 'junk' } } as const;
    const empty = await sync(before(held), { wellKnown: {} });
    const unread = await sync(before(held), { wellKnown: { deleteditems: { kind: 'permanent', status: 403, message: 'forbidden' } } });

    expect([empty.roles, unread.roles]).toEqual([NO_FIELD, NO_FIELD]);
  });
});

describe('the role of each folder when only the junk folder could not be read', () => {
  const refused = { junkemail: { kind: 'permanent', status: 403, message: 'forbidden' } } as const;

  it('is left out while no sync has given the roles', async () => {
    const synced = await sync(serializeMailboxState(stored()), { wellKnown: { deleteditems: 'bin', ...refused } });

    expect(synced.roles).toEqual(FOLDERS.map(() => undefined));
  });

  it('is left out too when the sync before did not know the trash, and its answer about the junk is not kept', async () => {
    const first = await sync(serializeMailboxState(stored()), { wellKnown: {} });
    const second = await sync(first.state, { wellKnown: { deleteditems: 'bin', ...refused } });

    expect(second.roles).toEqual(FOLDERS.map(() => undefined));
  });

  it('is deleted no more for a folder that the person took out of the trash', async () => {
    const held = { ...stored(), wellKnown: { deletedItems: 'bin' }, folderRoles: { bin: 'deleted', 'bin-old': 'deleted', 'bin-older': 'deleted', 'junk-ads': 'junk' } } as const;
    const synced = await sync(serializeMailboxState(held), {
      folders: [...TOP, folder('bin-old', 'Alt', 1)],
      children: { 'bin-old': CHILDREN['bin-old'], junk: CHILDREN.junk },
      wellKnown: refused,
    });

    expect(synced.roles).toEqual(['', 'deleted', '', '', '', 'junk']);
  });

  it('stays what it was, and a folder new in the trash is deleted', async () => {
    const held = { ...stored(), wellKnown: { deletedItems: 'bin' }, folderRoles: { bin: 'deleted', 'junk-ads': 'junk' } } as const;
    const synced = await sync(serializeMailboxState(held), { wellKnown: refused });

    expect(synced.roles).toEqual(['', 'deleted', 'deleted', 'deleted', '', 'junk']);
  });
});
