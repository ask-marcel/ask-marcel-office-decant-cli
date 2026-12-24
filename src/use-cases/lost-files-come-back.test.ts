import { describe, expect, it } from 'bun:test';
import type { MailMessage } from '../domain/mail-message.ts';
import { ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { ProgressFake } from '../test-helpers/progress-fake.ts';
import { createBringPictures } from './bring-pictures.ts';
import type { BringPictures } from './bring-pictures.ts';
import { createConvertAttachment } from './convert-attachment.ts';
import { createConvertFile } from './convert-file.ts';
import type { MailReaderError, ThreadReader } from './ports/mail-reader.ts';
import { createRenderThread } from './render-thread.ts';
import type { RenderThread, RenderThreadDeps } from './render-thread.ts';
import { createSyncGroup } from './sync-group.ts';
import { createSyncMailbox } from './sync-mailbox.ts';
import type { SourceRun } from './sync-site.ts';

const MAIL_STATE = 'kb/Mailbox/.sync-state.json';
const GROUP_STATE = 'kb/Group inboxes/Leads/.sync-state.json';
const SENT = '2026-09-08T09:00:00Z';
const BUSY: MailReaderError = { kind: 'throttled', message: 'TooManyRequests: busy' };
const DENIED: MailReaderError = { kind: 'permanent', status: 403, message: 'ErrorAccessDenied: refused' };
const BUDGET = { m1: [{ id: 'a1', name: 'Budget.docx', contentType: '', size: 10, isInline: false }] };

const message: MailMessage = {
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

type Turn = { readonly now: string; readonly refused?: MailReaderSeed; readonly first?: boolean };
type Ran = { readonly run: SourceRun; readonly calls: ReadonlyArray<string> };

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

const mailRun = async (files: FilesFake, { now, refused = {}, first = false }: Turn): Promise<Ran> => {
  const reader = createMailReaderFake({
    folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }],
    pages: [{ messages: first ? [message] : [], skipped: 0, deltaLink: 'cursor' }],
    conversations: { c1: [message] },
    attachments: BUDGET,
    ...refused,
  });
  const done = await createSyncMailbox({ ...depsAt(files, now), reader, renderThread: renderFrom(files, now, reader, 'kb/Mailbox') })(LIMITS);
  if (!done.ok) throw new Error(done.error.message);
  return { run: done.value, calls: reader.calls };
};

// The newer thread lands, so the runs after it no longer reach the older one by its date.
const THREADS = [
  { id: 'newer', topic: 'Newer', lastDelivered: '2026-09-09T09:00:00Z', hasAttachments: false },
  { id: 'c1', topic: 'Offsite', lastDelivered: SENT, hasAttachments: true },
];

const groupRun = async (files: FilesFake, { now, refused = {} }: Turn): Promise<Ran> => {
  const newer = { ...message, id: 'm2', conversationId: 'newer', received: '2026-09-09T09:00:00Z', hasAttachments: false };
  const reader = createGroupReaderFake({ threads: { g1: THREADS }, conversations: { 'g1|c1': [message], 'g1|newer': [newer] }, attachments: BUDGET, ...refused });
  const sync = createSyncGroup({ ...depsAt(files, now), reader, renderThreadFor: () => renderFrom(files, now, reader, 'kb/Group inboxes/Leads') });
  const done = await sync({ ...LIMITS, group: { id: 'g1', name: 'Leads', mail: 'leads@example.com' } });
  if (!done.ok) throw new Error(done.error.message);
  return { run: done.value, calls: reader.calls };
};

const SOURCES = [
  { name: 'a mail', run: mailRun, state: MAIL_STATE, bring: async (files: FilesFake) => passOver(files).mailbox(MAIL_STATE) },
  { name: 'a group conversation', run: groupRun, state: GROUP_STATE, bring: async (files: FilesFake) => passOver(files).group(GROUP_STATE) },
];

const cardOf = (files: FilesFake): string => [...files.written].find(([path]) => path.endsWith('/_attachments/Budget.docx.md'))?.[1] ?? '';

// Three runs that are refused, and the state as version 0.3.0 left it after them: no entry, no mark.
const leftBy030 = async (source: (typeof SOURCES)[number], error: MailReaderError): Promise<FilesFake> => {
  const files = createFilesFake();
  for (const hour of ['10', '11', '12']) await source.run(files, { now: `2026-09-10T${hour}:00:00Z`, refused: { failCalls: { attachmentBytes: error } }, first: hour === '10' });
  const state = JSON.parse(files.written.get(source.state) ?? '');
  const threads = Object.fromEntries(Object.entries<object>(state.threads).map(([id, thread]) => [id, { ...thread, spent: undefined }]));
  files.written.set(source.state, JSON.stringify({ ...state, threads, retry: {}, picturesBrought: undefined }));
  return files;
};

const asked = (ran: Ran): boolean => ran.calls.some((call) => call === 'attachments:m1');

describe('a file that version 0.3.0 gave up', () => {
  for (const source of SOURCES) {
    const later = async (files: FilesFake, now: string, refused?: MailReaderSeed): Promise<Ran> => {
      await source.bring(files);
      return source.run(files, { now, refused });
    };

    it.each([
      ['Microsoft was busy', BUSY],
      ['Microsoft refused it', DENIED],
    ])(`of ${source.name} comes with the first run when %s`, async (_, error) => {
      const files = await leftBy030(source, error);
      expect(cardOf(files)).toContain(error.message);

      const ran = await later(files, '2026-09-11T10:00:00Z');

      expect(cardOf(files)).toContain('converted a1');
      expect(ran.run.summary.failed).toBe(0);
      expect(JSON.parse(files.written.get(source.state) ?? '').retry).toStrictEqual({});
      expect(asked(await later(files, '2026-09-12T10:00:00Z'))).toBe(false);
    });

    it(`of ${source.name} is named, and asked for one time a day, while Microsoft is busy`, async () => {
      const files = await leftBy030(source, BUSY);
      const refused = { failCalls: { attachmentBytes: BUSY } };

      const first = await later(files, '2026-09-11T10:00:00Z', refused);

      expect(first.run.notes.gaveUp?.map((entry) => entry.item)).toEqual(['Budget.docx']);
      expect(asked(await later(files, '2026-09-11T11:00:00Z', refused))).toBe(false);
      expect(asked(await later(files, '2026-09-12T10:00:00Z', refused))).toBe(true);
    });

    it(`of ${source.name} is named and asked for one time when it stays refused for good`, async () => {
      const files = await leftBy030(source, DENIED);
      const refused = { failCalls: { attachmentBytes: DENIED } };

      const first = await later(files, '2026-09-11T10:00:00Z', refused);
      const second = await later(files, '2026-09-12T10:00:00Z', refused);

      expect(first.run.notes.gaveUp?.map((entry) => entry.item)).toEqual(['Budget.docx']);
      expect([asked(first), asked(second), second.run.summary.failed]).toEqual([true, false, 0]);
    });
  }
});
