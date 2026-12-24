import type { MailMessage } from '../domain/mail-message.ts';
import { err, ok } from '../domain/result.ts';
import { createClockFake } from './clock-fake.ts';
import { createDriveReaderFake } from './drive-reader-fake.ts';
import type { FilesFake } from './files-fake.ts';
import { createGroupReaderFake } from './group-reader-fake.ts';
import { createLoggerFake } from './logger-fake.ts';
import { createMailReaderFake } from './mail-reader-fake.ts';
import type { MailReaderSeed } from './mail-reader-fake.ts';
import { createProgressFake } from './progress-fake.ts';
import type { ProgressFake } from './progress-fake.ts';
import { createBringPictures } from '../use-cases/bring-pictures.ts';
import type { BringPictures } from '../use-cases/bring-pictures.ts';
import { createConvertAttachment } from '../use-cases/convert-attachment.ts';
import { createConvertFile } from '../use-cases/convert-file.ts';
import type { MailReaderError, ThreadReader } from '../use-cases/ports/mail-reader.ts';
import { createRenderThread } from '../use-cases/render-thread.ts';
import type { RenderThread, RenderThreadDeps } from '../use-cases/render-thread.ts';
import { createSyncGroup } from '../use-cases/sync-group.ts';
import { createSyncMailbox } from '../use-cases/sync-mailbox.ts';
import type { SourceRun } from '../use-cases/sync-site.ts';

// A mail and a group conversation that each carry one file, written by the real sync and the real render.
const MAIL_STATE = 'kb/Mailbox/.sync-state.json';
const GROUP_STATE = 'kb/Group inboxes/Leads/.sync-state.json';
const SENT = '2026-09-08T09:00:00Z';
export const BUSY: MailReaderError = { kind: 'throttled', message: 'TooManyRequests: busy' };
export const DENIED: MailReaderError = { kind: 'permanent', status: 403, message: 'ErrorAccessDenied: refused' };
const BUDGET = { m1: [{ id: 'a1', name: 'Budget.docx', contentType: '', size: 10, isInline: false }] };

export const message: MailMessage = {
  id: 'm1',
  conversationId: 'c1',
  subject: 'RE: Offsite',
  received: SENT,
  hasAttachments: true,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
};

const passOver = (files: FilesFake): BringPictures =>
  createBringPictures({
    files,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
    sizeOf: async () => 1,
    localImages: async () => ok([]),
    localMarkdown: async () => ok(''),
  });

// `refused` is what the source answers otherwise than with the one mail and its file, and `busyFor` the
// ids of the files whose bytes do not come.
export type Turn = { readonly now: string; readonly refused?: MailReaderSeed; readonly first?: boolean; readonly busyFor?: ReadonlyArray<string> };
export type Ran = { readonly run: SourceRun; readonly calls: ReadonlyArray<string> };

type Deps = Pick<RenderThreadDeps, 'files' | 'clock' | 'logger' | 'progress' | 'timezone'> & {
  readonly files: FilesFake;
  readonly progress: ProgressFake;
  readonly kbRoot: string;
};

const depsAt = (files: FilesFake, now: string): Deps => ({
  files,
  clock: createClockFake(now),
  logger: createLoggerFake(),
  progress: createProgressFake(),
  kbRoot: 'kb',
  timezone: 'UTC',
});

const renderFrom = (files: FilesFake, now: string, reader: ThreadReader, mailboxRoot: string): RenderThread => {
  const deps = depsAt(files, now);
  const drive = createDriveReaderFake();
  return createRenderThread({
    ...deps,
    reader,
    drive,
    mailboxRoot,
    sourceName: 'Mailbox',
    convertAttachment: createConvertAttachment({ ...deps, reader, unpackArchive: drive.localArchive, convertLocal: drive.localMarkdown }),
    convertFile: createConvertFile({ ...deps, reader: drive }),
  });
};

const LIMITS = { maxBytes: 1024, concurrency: 1, dryRun: false };

const refusing = <R extends ThreadReader>(reader: R, busyFor: ReadonlyArray<string>): R => ({
  ...reader,
  attachmentBytes: async (messageId, id) => (busyFor.includes(id) ? err(BUSY) : reader.attachmentBytes(messageId, id)),
});

const mailRun = async (files: FilesFake, { now, refused = {}, first = false, busyFor = [] }: Turn): Promise<Ran> => {
  const reader = createMailReaderFake({
    folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }],
    pages: [{ messages: first ? [message] : [], skipped: 0, deltaLink: 'cursor' }],
    conversations: { c1: [message] },
    attachments: BUDGET,
    ...refused,
  });
  const done = await createSyncMailbox({ ...depsAt(files, now), reader, renderThread: renderFrom(files, now, refusing(reader, busyFor), 'kb/Mailbox') })(LIMITS);
  if (!done.ok) throw new Error(done.error.message);
  return { run: done.value, calls: reader.calls };
};

// The newer thread lands, so the runs after it no longer reach the older one by its date.
const THREADS = [
  { id: 'newer', topic: 'Newer', lastDelivered: '2026-09-09T09:00:00Z', hasAttachments: false },
  { id: 'c1', topic: 'Offsite', lastDelivered: SENT, hasAttachments: true },
];

const groupRun = async (files: FilesFake, { now, refused = {}, busyFor = [] }: Turn): Promise<Ran> => {
  const newer = { ...message, id: 'm2', conversationId: 'newer', received: '2026-09-09T09:00:00Z', hasAttachments: false };
  const reader = createGroupReaderFake({ threads: { g1: THREADS }, conversations: { 'g1|c1': [message], 'g1|newer': [newer] }, attachments: BUDGET, ...refused });
  const sync = createSyncGroup({ ...depsAt(files, now), reader, renderThreadFor: () => renderFrom(files, now, refusing(reader, busyFor), 'kb/Group inboxes/Leads') });
  const done = await sync({ ...LIMITS, group: { id: 'g1', name: 'Leads', mail: 'leads@example.com' } });
  if (!done.ok) throw new Error(done.error.message);
  return { run: done.value, calls: reader.calls };
};

export type ThreadSource = {
  readonly name: string;
  readonly state: string;
  readonly run: (files: FilesFake, turn: Turn) => Promise<Ran>;
  // The one look at what version 0.3.0 left out, which the program makes before the sync.
  readonly bring: (files: FilesFake) => Promise<unknown>;
};

export const SOURCES: readonly [ThreadSource, ThreadSource] = [
  { name: 'a mail', run: mailRun, state: MAIL_STATE, bring: async (files: FilesFake) => passOver(files).mailbox(MAIL_STATE) },
  { name: 'a group conversation', run: groupRun, state: GROUP_STATE, bring: async (files: FilesFake) => passOver(files).group(GROUP_STATE) },
];
