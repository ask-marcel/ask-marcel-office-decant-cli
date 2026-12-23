import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { MailReaderError } from './ports/mail-reader.ts';
import type { StepError } from './ports/step-error.ts';
import { createRenderThread } from './render-thread.ts';
import { createSyncMailbox } from './sync-mailbox.ts';
import type { SourceRun } from './sync-site.ts';

const BUSY: MailReaderError = { kind: 'throttled', message: 'TooManyRequests' };
const DENIED: MailReaderError = { kind: 'permanent', status: 403, message: 'Access denied' };
const SIGNED_OUT: MailReaderError = { kind: 'auth', message: 'sign in again' };

const mail = (id: string, folderId: string, over: Partial<MailMessage> = {}): MailMessage => ({
  id,
  conversationId: `conv-${id}`,
  subject: `Budget ${id}`,
  received: '2026-09-08T09:00:00Z',
  hasAttachments: false,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
  folderId,
  internetMessageId: `<${id}@example.com>`,
  ...over,
});

// The mailbox as Microsoft holds it now. `news` is what the kept cursor of a folder brings, and a folder
// with no cursor brings all it holds. A conversation is read over every folder, as Outlook does.
type Mailbox = {
  readonly holds: ReadonlyArray<MailMessage>;
  readonly news?: Readonly<Record<string, ReadonlyArray<MailMessage>>>;
  readonly refuse?: Readonly<Record<string, MailReaderError>>;
};

type Ran = { readonly outcome: Result<SourceRun, StepError>; readonly rows: ReadonlyArray<Change>; readonly asked: ReadonlyArray<string>; readonly whole: ReadonlyArray<string> };

const FOLDERS = ['Inbox', 'Projects', 'Archive', 'Travel', 'Old'];

const run = async (files: FilesFake, mailbox: Mailbox, folders: ReadonlyArray<string> = FOLDERS.slice(0, 2)): Promise<Ran> => {
  const rows: Change[] = [];
  const asked: string[] = [];
  const whole: string[] = [];
  const page = (folder: string, messages: ReadonlyArray<MailMessage>): ReturnType<ReturnType<typeof createMailReaderFake>['deltaFrom']> => {
    asked.push(folder);
    const refused = mailbox.refuse?.[folder];
    return Promise.resolve(refused === undefined ? ok({ messages, skipped: 0, deltaLink: folder }) : err(refused));
  };
  const reader = {
    ...createMailReaderFake({ folders: folders.map((id) => ({ id, name: id, childCount: 0, itemCount: 1 })) }),
    folderDelta: async (folder: string) => {
      whole.push(folder);
      return page(
        folder,
        mailbox.holds.filter((one) => one.folderId === folder)
      );
    },
    deltaFrom: async (cursor: string) => page(cursor, mailbox.news?.[cursor] ?? []),
    conversation: async (id: string) => ok(mailbox.holds.filter((one) => one.conversationId === id)),
  };
  const [clock, logger, progress] = [createClockFake('2026-09-10T14:00:00Z'), createLoggerFake(), createProgressFake()];
  const nothing = async (): Promise<never> => Promise.reject(new Error('no file in this mailbox'));
  const renderThread = createRenderThread({
    reader,
    drive: createDriveReaderFake(),
    files,
    convertAttachment: nothing,
    convertFile: nothing,
    clock,
    logger,
    progress,
    mailboxRoot: 'kb/Mailbox',
    sourceName: 'Mailbox',
    timezone: 'UTC',
  });
  const syncMailbox = createSyncMailbox({ reader, files, clock, logger, progress, kbRoot: 'kb', timezone: 'UTC', renderThread });
  const recordChanges = async (added: ReadonlyArray<Change>): Promise<Result<void, StepError>> => {
    rows.push(...added);
    return ok(undefined);
  };
  return { outcome: await syncMailbox({ maxBytes: 1024, concurrency: 1, dryRun: false, recordChanges }), rows, asked, whole };
};

const notesIn = (files: FilesFake): ReadonlyArray<string> =>
  [...files.written.keys()].filter((path) => path.includes('/threads/') && path.endsWith('.md') && !path.includes('_archive'));
const failedIn = ({ outcome }: Ran): ReadonlyArray<string> => (outcome.ok ? outcome.value.notes.failed.map(({ path, reason }) => `${path}: ${reason}`) : [outcome.error.step]);
const saying = (folder: string, reason: string): string => `folder ${folder}: its new mail was not read, and the next run asks again: ${reason}`;

describe('one folder of the mailbox that Microsoft refuses', () => {
  for (const refusal of [BUSY, DENIED]) {
    it(`${refusal.message}: the mail of the other folder comes, the folder is named in each run, and its mail comes when it answers`, async () => {
      const files = createFilesFake();
      const holds = [mail('a', 'Inbox'), mail('b', 'Projects')];

      const first = await run(files, { holds, refuse: { Inbox: refusal } });
      const second = await run(files, { holds, refuse: { Inbox: refusal } });

      expect([failedIn(first), failedIn(second)]).toEqual([[saying('Inbox', refusal.message)], [saying('Inbox', refusal.message)]]);
      expect(first.outcome.ok && first.outcome.value.summary).toMatchObject({ converted: 1, failed: 1 });
      expect(notesIn(files)).toHaveLength(1);
      const third = await run(files, { holds });
      expect(failedIn(third)).toStrictEqual([]);
      expect(notesIn(files)).toHaveLength(2);
    });
  }

  it('keeps the place it was read to, so the next run reads what this one missed', async () => {
    const files = createFilesFake();
    const old = mail('a', 'Inbox');
    await run(files, { holds: [old] });
    const fresh = mail('c', 'Inbox');

    await run(files, { holds: [old, fresh], news: { Inbox: [fresh] }, refuse: { Inbox: BUSY } });
    expect(notesIn(files)).toHaveLength(1);
    const { rows, whole } = await run(files, { holds: [old, fresh], news: { Inbox: [fresh] } });

    expect(rows.map(({ kind }) => kind)).toEqual(['added']);
    expect(whole).toStrictEqual([]);
    expect(notesIn(files)).toHaveLength(2);
  });

  it('a mail that moved into it from a folder that answers is not taken as deleted, and is written one time', async () => {
    const files = createFilesFake();
    await run(files, { holds: [mail('a', 'Inbox')] });
    const [note] = notesIn(files);
    const moved = mail('a-moved', 'Projects', { conversationId: 'conv-a', subject: 'Budget a', internetMessageId: '<a@example.com>' });
    const gone = mail('a', 'Inbox', { conversationId: '', isDeleted: true });

    const refused = await run(files, { holds: [moved], news: { Inbox: [gone], Projects: [moved] }, refuse: { Projects: BUSY } });
    expect(notesIn(files)).toEqual([note ?? '']);
    expect(refused.rows.map(({ kind, folder, previousFolder }) => ({ kind, folder, previousFolder }))).toEqual([{ kind: 'moved', folder: 'Projects', previousFolder: 'Inbox' }]);
    const answered = await run(files, { holds: [moved], news: { Projects: [moved] } });

    expect(answered.rows).toStrictEqual([]);
    expect(notesIn(files)).toEqual([note ?? '']);
    expect(files.written.get(note ?? '')).toContain('Projects');
  });

  it('a mail that moved into one that was never read has the name of that folder', async () => {
    const files = createFilesFake();
    await run(files, { holds: [mail('a', 'Inbox')], refuse: { Projects: DENIED } });
    const moved = mail('a-moved', 'Projects', { conversationId: 'conv-a', internetMessageId: '<a@example.com>' });
    const gone = mail('a', 'Inbox', { conversationId: '', isDeleted: true });

    const { rows } = await run(files, { holds: [moved], news: { Inbox: [gone] }, refuse: { Projects: DENIED } });

    expect(rows).toEqual([expect.objectContaining({ kind: 'moved', folder: 'Projects', previousFolder: 'Inbox' })]);
  });

  it('a conversation in both folders is written one time', async () => {
    const files = createFilesFake();
    const holds = [mail('a', 'Inbox'), mail('b', 'Projects', { conversationId: 'conv-a', subject: 'RE: Budget a', received: '2026-09-08T10:00:00Z' })];

    const first = await run(files, { holds, refuse: { Projects: BUSY } });
    const second = await run(files, { holds });

    expect(notesIn(files)).toHaveLength(1);
    expect([first.rows.map(({ kind }) => kind), second.rows]).toEqual([['added'], []]);
  });
});

describe('several folders of the mailbox that Microsoft refuses', () => {
  const all = (refusal: MailReaderError): Mailbox['refuse'] => Object.fromEntries(FOLDERS.map((folder) => [folder, refusal]));

  it('every one of them is a refusal of the mailbox, said one time', async () => {
    const { outcome, asked } = await run(createFilesFake(), { holds: [], refuse: all(DENIED) }, FOLDERS);

    expect(outcome).toEqual(err({ step: 'sweepFolder', cause: 'permanent', message: 'Access denied' }));
    expect(asked).toEqual(FOLDERS);
  });

  it('a busy Microsoft is asked for three of them and no more', async () => {
    const { outcome, asked } = await run(createFilesFake(), { holds: [], refuse: all(BUSY) }, FOLDERS);

    expect(outcome.ok).toBe(false);
    expect(asked).toEqual(FOLDERS.slice(0, 3));
  });

  it('the folders that were not asked for are named too, and come with the next run', async () => {
    const files = createFilesFake();
    const holds = FOLDERS.map((folder) => mail(folder, folder));

    const first = await run(files, { holds, refuse: { Projects: BUSY, Archive: BUSY, Travel: BUSY } }, FOLDERS);
    await run(files, { holds }, FOLDERS);

    expect(first.asked).toEqual(FOLDERS.slice(0, 4));
    expect(failedIn(first)).toEqual(FOLDERS.slice(1).map((folder) => saying(folder, 'TooManyRequests')));
    expect(notesIn(files)).toHaveLength(FOLDERS.length);
  });

  it('a folder that answers between two busy ones lets the others be asked for', async () => {
    const { asked } = await run(createFilesFake(), { holds: [], refuse: { Inbox: BUSY, Projects: BUSY, Travel: BUSY } }, FOLDERS);

    expect(asked).toEqual(FOLDERS);
  });

  it('a sign-in that ended stops the mailbox at once, and nothing of the run is kept', async () => {
    const files = createFilesFake();
    const { outcome, asked } = await run(files, { holds: [mail('a', 'Inbox')], refuse: { Projects: SIGNED_OUT } }, FOLDERS);

    expect(outcome).toEqual(err({ step: 'sweepFolder', cause: 'auth', message: 'sign in again' }));
    expect(asked).toEqual(['Inbox', 'Projects']);
    expect([...files.written.values()].some((text) => text.includes('conv-a'))).toBe(false);
  });
});
