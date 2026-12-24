import { emptyMailboxState, parseMailboxState, serializeMailboxState, withFolderCursor, withThread } from '../domain/mail-state.ts';
import type { MailboxState } from '../domain/mail-state.ts';
import type { MailDeltaPage, MailMessage } from '../domain/mail-message.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createClockFake } from './clock-fake.ts';
import { createFilesFake } from './files-fake.ts';
import type { FilesFake } from './files-fake.ts';
import { createLoggerFake } from './logger-fake.ts';
import { createMailReaderFake } from './mail-reader-fake.ts';
import { createProgressFake } from './progress-fake.ts';
import { withLostMailOwed } from '../use-cases/lost-mail-owed.ts';
import type { MailReaderError } from '../use-cases/ports/mail-reader.ts';
import type { StepError } from '../use-cases/ports/step-error.ts';
import { createSyncMailbox } from '../use-cases/sync-mailbox.ts';
import type { SourceRun } from '../use-cases/sync-site.ts';

const STATE = 'kb/Mailbox/.sync-state.json';
const PAGE = 100;
export const BUSY: MailReaderError = { kind: 'throttled', message: 'TooManyRequests' };
export const EXPIRED: MailReaderError = { kind: 'permanent', status: 410, message: 'SyncStateNotFound' };
export const GONE: MailReaderError = { kind: 'permanent', status: 404, message: 'ErrorItemNotFound' };
export const SAID = 'Mailbox: looked one time for mail that version 0.3.0 did not copy.';

export const message = (id: string, over: Partial<MailMessage> = {}): MailMessage => ({
  id,
  conversationId: `conv-${id}`,
  subject: `RE: Budget ${id}`,
  received: '2026-09-08T09:00:00Z',
  hasAttachments: false,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
  ...over,
});

const recordFor = (conversationId: string, messageIds: ReadonlyArray<string>): MailboxState['threads'][string] => ({
  folder: conversationId,
  conversationIds: [conversationId],
  file: `threads/${conversationId}/note.md`,
  messageIds,
  messages: messageIds.map((id) => ({
    id,
    received: '2026-09-08T09:00:00Z',
    subject: 'Budget',
    to: [],
    cc: [],
    folder: 'inbox',
    folderId: 'inbox',
    flag: 'notFlagged',
    importance: 'normal',
    categories: [],
    draft: false,
    internetMessageId: `<${id}@example.com>`,
    preview: '',
    attachments: [],
    linked: [],
  })),
  lastMessage: '2026-09-08T09:00:00Z',
  attachments: [],
  inlineImages: [],
});

// The mailbox as Microsoft holds it: the messages of each folder, in pages of 100. The folder link of the
// copy brings nothing new. `refuse` answers for a page, by its name, in place of the page.
type Mailbox = { readonly [folder: string]: ReadonlyArray<MailMessage> };

type Seed = {
  readonly mailbox: Mailbox;
  readonly refuse?: Readonly<Record<string, MailReaderError | undefined>>;
  readonly headers?: Readonly<Record<string, MailReaderError>>;
  readonly news?: ReadonlyArray<MailMessage>;
  readonly since?: string;
  readonly dryRun?: boolean;
  readonly stopAt?: string;
  // The answer to each link that the copy kept from before.
  readonly sweepRefused?: MailReaderError;
};

type Ran = { readonly run: SourceRun; readonly pages: ReadonlyArray<string>; readonly asked: ReadonlyArray<string>; readonly rendered: ReadonlyArray<string> };

export const sync = async (files: FilesFake, seed: Seed): Promise<Result<Ran, StepError>> => {
  const { mailbox, refuse = {}, headers = {}, news = [], since, dryRun = false, stopAt, sweepRefused } = seed;
  const pages: string[] = [];
  const asked: string[] = [];
  const rendered: string[] = [];
  const page = (name: string, folder: string, from: number, day: string): Result<MailDeltaPage, MailReaderError> => {
    pages.push(name);
    if (name === stopAt) throw new Error('killed');
    const refused = refuse[name];
    if (refused !== undefined) return err(refused);
    const held = (mailbox[folder] ?? []).filter((one) => one.received >= day);
    const more = from + PAGE < held.length;
    return ok({ messages: held.slice(from, from + PAGE), skipped: 0, ...(more ? { nextLink: `${folder}|${String(from + PAGE)}|${day}` } : { deltaLink: `new-${folder}` }) });
  };
  const read = createMailReaderFake({ folders: Object.keys(mailbox).map((id) => ({ id, name: id, childCount: 0, itemCount: 1 })) });
  const syncMailbox = createSyncMailbox({
    files: withLostMailOwed(files),
    clock: createClockFake('2026-09-10T14:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    reader: {
      ...read,
      folderDelta: async (folder, day) => page(`${folder}|0|${day ?? ''}`, folder, 0, day ?? ''),
      deltaFrom: async (cursor) => {
        const [folder = '', from, day = ''] = cursor.split('|');
        if (from === undefined && sweepRefused !== undefined) return err(sweepRefused);
        return from === undefined ? ok({ messages: folder.endsWith('inbox') ? news : [], skipped: 0, deltaLink: folder }) : page(cursor, folder, Number(from), day);
      },
      messageHeaders: async (id) => {
        asked.push(id);
        const refusal = headers[id];
        return refusal === undefined ? ok([{ name: 'Message-ID', value: `<${id}@example.com>` }]) : err(refusal);
      },
    },
    renderThread: async (input) => {
      rendered.push(...input.conversationIds);
      return ok({ kind: 'rendered', thread: { record: recordFor(input.threadId, []), linked: {}, attachments: {}, filesSkipped: [], filesFailed: [] } });
    },
  });
  const done = await syncMailbox({ maxBytes: 1024, concurrency: 1, dryRun, since });
  return done.ok ? ok({ run: done.value, pages, asked, rendered }) : done;
};

export const run = async (files: FilesFake, seed: Seed): Promise<Ran> => {
  const done = await sync(files, seed);
  if (!done.ok) throw new Error(done.error.message);
  return done.value;
};

// A copy as 0.3.0 left it: a cursor in each folder, and each of `held` in a thread of its own.
export const copyOf = (folders: ReadonlyArray<string>, held: ReadonlyArray<MailMessage> = [], over: Partial<MailboxState> = {}): FilesFake => {
  const cursors = folders.reduce((state, id) => withFolderCursor(state, id, id, `kept-${id}`), emptyMailboxState());
  const full = {
    ...cursors,
    conversations: Object.fromEntries(held.map((one) => [one.conversationId, { threadId: one.conversationId, root: `<${one.id}@example.com>` }])),
    threads: Object.fromEntries(held.flatMap((one) => Object.entries(withThread(emptyMailboxState(), one.conversationId, recordFor(one.conversationId, [one.id])).threads))),
  };
  return createFilesFake({ texts: { [STATE]: serializeMailboxState({ ...full, ...over }) } });
};

export const stateOf = async (files: FilesFake): Promise<MailboxState> => {
  const text = await files.readText(STATE);
  const parsed = parseMailboxState(JSON.parse(text.ok ? text.value : '{}'));
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
};

// Many messages, of a few conversations when `over` says so: each conversation is one thread to write.
export const many = (count: number, over: (at: number) => Partial<MailMessage> = () => ({})): ReadonlyArray<MailMessage> =>
  Array.from({ length: count }, (_unused, at) => message(`m${String(at)}`, over(at)));
