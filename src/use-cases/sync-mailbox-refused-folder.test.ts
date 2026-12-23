import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { MailFolder } from '../domain/mail-folder.ts';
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
  // The folders inside a folder, and the ones whose list of them is refused.
  readonly inside?: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly unlisted?: Readonly<Record<string, MailReaderError>>;
  readonly trash?: string;
};

type Ran = {
  readonly outcome: Result<SourceRun, StepError>;
  readonly rows: ReadonlyArray<Change>;
  readonly asked: ReadonlyArray<string>;
  readonly whole: ReadonlyArray<string>;
  readonly listed: ReadonlyArray<string>;
};

const STATE = 'kb/Mailbox/.sync-state.json';
const FOLDERS = ['Inbox', 'Projects', 'Archive', 'Travel', 'Old'];

const run = async (files: FilesFake, mailbox: Mailbox, folders: ReadonlyArray<string> = FOLDERS.slice(0, 2), dryRun = false): Promise<Ran> => {
  const rows: Change[] = [];
  const asked: string[] = [];
  const [whole, listed]: [string[], string[]] = [[], []];
  const shown = (id: string): MailFolder => ({ id, name: id, childCount: mailbox.inside?.[id]?.length ?? 0, itemCount: 1 });
  const page = (folder: string, messages: ReadonlyArray<MailMessage>): ReturnType<ReturnType<typeof createMailReaderFake>['deltaFrom']> => {
    asked.push(folder);
    const refused = mailbox.refuse?.[folder];
    return Promise.resolve(refused === undefined ? ok({ messages, skipped: 0, deltaLink: folder }) : err(refused));
  };
  const reader = {
    ...createMailReaderFake({ folders: folders.map(shown), ...(mailbox.trash === undefined ? {} : { wellKnown: { deleteditems: mailbox.trash } }) }),
    listChildFolders: async (folder: string) => {
      listed.push(folder);
      const refused = mailbox.unlisted?.[folder];
      return refused === undefined ? ok((mailbox.inside?.[folder] ?? []).map(shown)) : err(refused);
    },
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
  return { outcome: await syncMailbox({ maxBytes: 1024, concurrency: 1, dryRun, recordChanges }), rows, asked, whole, listed };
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

  it('keeps the count of what its cursor returned, which says when it must be read whole', async () => {
    const files = createFilesFake();
    const path = 'kb/Mailbox/.sync-state.json';
    type Folders = { readonly folders: Record<string, unknown> };
    const state = (): Folders => JSON.parse(files.written.get(path) ?? '{}') as Folders;
    await run(files, { holds: [] });
    await files.writeText(path, JSON.stringify({ ...state(), folders: { ...state().folders, Inbox: { name: 'Inbox', deltaLink: 'Inbox', filtered: 4999 } } }));

    await run(files, { holds: [], refuse: { Inbox: BUSY } });

    expect(state().folders['Inbox']).toEqual({ name: 'Inbox', deltaLink: 'Inbox', filtered: 4999 });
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
    const files = createFilesFake();
    const { outcome, asked } = await run(files, { holds: [], refuse: all(DENIED) }, FOLDERS);

    expect(outcome).toEqual(err({ step: 'sweepFolder', cause: 'permanent', message: 'Access denied', status: 403 }));
    expect(asked).toEqual(FOLDERS);
    expect(files.written.size).toBe(0);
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

  it('the folders that were not asked for are the first ones of the next run, so none is left out for ever', async () => {
    const files = createFilesFake();
    const holds = FOLDERS.map((folder) => mail(folder, folder));
    const refuse = { Projects: BUSY, Archive: BUSY, Travel: BUSY };
    await run(files, { holds, refuse }, FOLDERS);

    const second = await run(files, { holds, refuse }, FOLDERS);

    expect(second.asked).toEqual(['Old', 'Inbox', 'Projects', 'Archive', 'Travel']);
    expect(notesIn(files)).toHaveLength(2);
    expect((await run(files, { holds }, FOLDERS)).asked).toEqual(FOLDERS);
  });

  it('the first ones of the next run are kept when no folder answered in this one', async () => {
    const files = createFilesFake();
    const holds = FOLDERS.map((folder) => mail(folder, folder));
    const refuse = { Inbox: BUSY, Projects: BUSY, Archive: BUSY };
    await run(files, { holds, refuse }, FOLDERS);

    const second = await run(files, { holds, refuse }, FOLDERS);

    expect(second.asked).toEqual(['Travel', 'Old', 'Inbox', 'Projects', 'Archive']);
    expect(notesIn(files)).toHaveLength(2);
  });

  it('a dry run in which no folder answers writes nothing', async () => {
    const files = createFilesFake();
    await run(files, { holds: [] }, FOLDERS);
    const [before, writes] = [files.written.get(STATE), files.writeLog.length];

    const { outcome } = await run(files, { holds: [], refuse: Object.fromEntries(FOLDERS.map((folder) => [folder, BUSY])) }, FOLDERS, true);

    expect(outcome.ok).toBe(false);
    expect(files.writeLog).toHaveLength(writes);
    expect(files.written.get(STATE)).toBe(before);
  });

  it('the reason of the first one is given when none answers', async () => {
    const { outcome } = await run(createFilesFake(), { holds: [], refuse: { Inbox: DENIED, Projects: BUSY } });

    expect(outcome).toMatchObject({ ok: false, error: { message: 'Access denied' } });
  });

  it('a nested one keeps its place while the folder it sits in is not listed, and leaves when it is gone', async () => {
    const files = createFilesFake();
    const inside = { Travel: ['Alpha'] };
    type Waits = { readonly askFirst?: { readonly mail: ReadonlyArray<string> } };
    const waits = (): Waits['askFirst'] => (JSON.parse(files.written.get('kb/Mailbox/.sync-state.json') ?? '{}') as Waits).askFirst;
    await run(files, { holds: [], inside, refuse: { Inbox: BUSY, Projects: BUSY, Archive: BUSY } }, FOLDERS.slice(0, 4));
    expect(waits()?.mail).toEqual(['Travel', 'Alpha']);

    const unsure = await run(files, { holds: [], inside, unlisted: { Travel: BUSY } }, FOLDERS.slice(0, 4));

    expect(unsure.asked).not.toContain('Alpha');
    expect(waits()?.mail).toEqual(['Alpha']);
    await run(files, { holds: [] }, FOLDERS.slice(0, 4));
    expect(waits()).toBeUndefined();
  });

  it('one that waits stays ahead of the ones that began to wait after it', async () => {
    const files = createFilesFake();
    const busy = (...folders: ReadonlyArray<string>): Mailbox => ({ holds: [], refuse: Object.fromEntries(folders.map((folder) => [folder, BUSY])) });
    const many = [...FOLDERS, 'Sales', 'Legal', 'Team'];
    await run(files, busy('Inbox', 'Projects', 'Archive'), many);
    const second = await run(files, busy('Travel', 'Old', 'Sales'), many);
    const third = await run(files, busy(), many);

    expect(second.asked).toEqual(['Travel', 'Old', 'Sales']);
    expect(third.asked).toEqual(['Legal', 'Team', 'Inbox', 'Projects', 'Archive', 'Travel', 'Old', 'Sales']);
  });

  it('no access to a folder between busy ones is an answer, so the others are asked for', async () => {
    const { asked } = await run(createFilesFake(), { holds: [], refuse: { Inbox: BUSY, Projects: BUSY, Archive: DENIED, Travel: BUSY } }, FOLDERS);

    expect(asked).toEqual(FOLDERS);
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

describe('the folders inside a folder, when Microsoft refuses the list of them', () => {
  const inside = { Projects: ['Alpha'] };
  const top = ['Inbox', 'Projects'];
  const notListed = (folder: string, reason: string): string => `folder ${folder}: the folders inside it were not listed, and the next run asks again: ${reason}`;

  for (const refusal of [BUSY, DENIED]) {
    it(`${refusal.message}: new mail of a nested folder that is known comes all the same, from where it was read to`, async () => {
      const files = createFilesFake();
      const old = mail('a', 'Alpha');
      await run(files, { holds: [old], inside }, top);
      const fresh = mail('b', 'Alpha');

      const { outcome, rows, whole, asked } = await run(files, { holds: [old, fresh], news: { Alpha: [fresh] }, inside, unlisted: { Projects: refusal } }, top);

      expect(outcome.ok && outcome.value.notes.failed.map(({ path, reason }) => `${path}: ${reason}`)).toEqual([notListed('Projects', refusal.message)]);
      expect(asked).toEqual(['Inbox', 'Projects', 'Alpha']);
      expect(whole).toStrictEqual([]);
      expect(rows.map(({ kind }) => kind)).toEqual(['added']);
      expect(notesIn(files)).toHaveLength(2);
    });
  }

  it('a nested folder that nobody knows yet comes with the run that gets the list', async () => {
    const files = createFilesFake();
    const holds = [mail('a', 'Inbox'), mail('b', 'Alpha')];

    await run(files, { holds, inside, unlisted: { Projects: BUSY } }, top);
    expect(notesIn(files)).toHaveLength(1);
    const { outcome } = await run(files, { holds, inside }, top);

    expect(outcome.ok && outcome.value.summary.failed).toBe(0);
    expect(notesIn(files)).toHaveLength(2);
  });

  it('a known nested folder that is refused too keeps its place', async () => {
    const files = createFilesFake();
    await run(files, { holds: [mail('a', 'Alpha')], inside }, top);
    const fresh = mail('b', 'Alpha');
    const refused = await run(files, { holds: [fresh], inside, unlisted: { Projects: BUSY }, refuse: { Alpha: BUSY } }, top);
    const { whole } = await run(files, { holds: [fresh], news: { Alpha: [fresh] }, inside }, top);

    expect(failedIn(refused)).toEqual([notListed('Projects', 'TooManyRequests'), saying('Alpha', 'TooManyRequests')]);
    expect(whole).toStrictEqual([]);
    expect(notesIn(files)).toHaveLength(2);
  });

  it('a known nested folder that is gone is no failure, and is not asked for again', async () => {
    const files = createFilesFake();
    await run(files, { holds: [], inside }, top);
    const mailbox: Mailbox = { holds: [], inside, unlisted: { Projects: DENIED }, refuse: { Alpha: { kind: 'permanent', status: 404, message: 'not found' } } };

    expect(failedIn(await run(files, mailbox, top))).toEqual([notListed('Projects', 'Access denied')]);
    expect((await run(files, mailbox, top)).asked).toEqual(top);
  });

  it('a folder of the list that is gone since is named, as it is not known what became of it', async () => {
    const files = createFilesFake();
    const gone: MailReaderError = { kind: 'permanent', status: 404, message: 'not found' };

    expect(failedIn(await run(files, { holds: [], refuse: { Projects: gone } }, top))).toEqual([saying('Projects', 'not found')]);
  });

  it('a mail in the trash keeps its mark while the list of the trash is refused', async () => {
    const files = createFilesFake();
    const trash = 'Projects';
    const role = (): unknown => (JSON.parse(files.written.get('kb/Mailbox/.sync-state.json') ?? '{}') as { folderRoles?: unknown }).folderRoles;
    await run(files, { holds: [], inside, trash }, top);
    const before = role();
    await run(files, { holds: [], inside, trash, unlisted: { Projects: BUSY } }, top);

    expect(before).toMatchObject({ Projects: 'deleted', Alpha: 'deleted' });
    expect(role()).toEqual(before);
  });

  it('a busy Microsoft is asked for three of the lists and no more, and the next run begins with the others', async () => {
    const files = createFilesFake();
    const each = Object.fromEntries(FOLDERS.map((folder) => [folder, [`in ${folder}`]]));
    const unlisted = { Projects: BUSY, Archive: BUSY, Travel: BUSY };
    const holds = [mail('a', 'in Old')];

    const first = await run(files, { holds, inside: each, unlisted }, FOLDERS);
    expect(first.listed).toEqual(FOLDERS.slice(0, 4));
    expect(failedIn(first)).toEqual(FOLDERS.slice(1).map((folder) => notListed(folder, 'TooManyRequests')));
    const second = await run(files, { holds, inside: each, unlisted }, FOLDERS);

    expect(second.listed).toEqual(['Old', 'Inbox', 'Projects', 'Archive', 'Travel']);
    expect(notesIn(files)).toHaveLength(1);
    expect((await run(files, { holds, inside: each }, FOLDERS)).listed).toEqual(FOLDERS);
  });

  it('a nested folder whose list waits keeps its place while the folder it sits in is not listed', async () => {
    const files = createFilesFake();
    const nested = { Inbox: ['in Inbox'], Projects: ['in Projects'], Archive: ['in Archive'], Travel: ['Trips', 'Hotels'], Trips: ['Paris'], Hotels: ['Lisbon'] };
    const busy = (...folders: ReadonlyArray<string>): Mailbox => ({ holds: [], inside: nested, unlisted: Object.fromEntries(folders.map((folder) => [folder, BUSY])) });
    const four = ['Travel', 'Inbox', 'Projects', 'Archive'];

    expect((await run(files, busy('Inbox', 'Projects', 'Archive'), four)).listed).toEqual(four);
    expect((await run(files, busy('Travel', 'Inbox', 'Projects', 'Archive'), four)).listed).toEqual(['Travel', 'Inbox', 'Projects']);
    const third = await run(files, busy(), four);

    expect(third.listed).toEqual(['Archive', 'Travel', 'Trips', 'Hotels', 'Inbox', 'Projects']);
    expect((await run(files, busy(), four)).listed).toEqual([...four, 'Trips', 'Hotels']);
  });

  it('a folder whose list waits and that is gone leaves the line', async () => {
    const files = createFilesFake();
    const each = Object.fromEntries(FOLDERS.map((folder) => [folder, [`in ${folder}`]]));
    const waits = (): boolean => (files.written.get('kb/Mailbox/.sync-state.json') ?? '').includes('askFirst');
    await run(files, { holds: [], inside: each, unlisted: { Projects: BUSY, Archive: BUSY, Travel: BUSY } }, FOLDERS);
    expect(waits()).toBe(true);
    await run(files, { holds: [], inside: each }, FOLDERS.slice(0, 4));

    expect(waits()).toBe(false);
  });

  it('a folder that the mailbox no longer has is not asked for when every list came', async () => {
    const files = createFilesFake();
    await run(files, { holds: [], inside }, top);

    expect((await run(files, { holds: [] }, top)).asked).toEqual(top);
  });

  it('the outbox is not asked for, also when an earlier version read it', async () => {
    const files = createFilesFake();
    const path = 'kb/Mailbox/.sync-state.json';
    await run(files, { holds: [], inside }, top);
    const state = JSON.parse(files.written.get(path) ?? '{}') as { folders: Record<string, unknown> };
    await files.writeText(path, JSON.stringify({ ...state, folders: { ...state.folders, Outbox: { name: 'Outbox', deltaLink: 'Outbox' } } }));

    expect((await run(files, { holds: [], inside, unlisted: { Projects: BUSY } }, [...top, 'Outbox'])).asked).toEqual([...top, 'Alpha']);
  });

  it('a sign-in that ended stops the mailbox', async () => {
    const { outcome } = await run(createFilesFake(), { holds: [], inside, unlisted: { Projects: SIGNED_OUT } }, top);

    expect(outcome).toMatchObject({ ok: false, error: { step: 'listFolders', cause: 'auth' } });
  });
});

describe('the one search for lost mail while the folders inside a folder are refused', () => {
  const top = ['Inbox', 'Projects'];
  const inside = { Projects: ['Alpha'] };
  // A copy of a version that knew nothing of the search.
  const owedCopy = async (): Promise<FilesFake> => {
    const files = createFilesFake();
    await run(files, { holds: [mail('m1', 'Inbox')], inside }, top);
    const { lostMailSearched, ...state } = JSON.parse(files.written.get(STATE) ?? '{}');
    expect(lostMailSearched).toBe(true);
    files.written.set(STATE, JSON.stringify({ ...state, lostMail: { done: [], at: [], found: [] } }));
    return files;
  };
  const remarkOf = ({ outcome }: Ran): string | undefined => (outcome.ok ? outcome.value.remark : undefined);

  it('reads the nested folder that is known, and says no word of the folders that it cannot know', async () => {
    const files = await owedCopy();
    const lost = mail('lost', 'Alpha');

    const ran = await run(files, { holds: [mail('m1', 'Inbox'), lost], news: {}, inside, unlisted: { Projects: DENIED } }, top);

    expect(ran.whole).toEqual(['Inbox', 'Projects', 'Alpha']);
    expect(ran.rows.map((row) => row.kind)).toEqual(['added']);
    expect(remarkOf(ran)).toContain('In the folders that it read:');
  });

  it('says that it read all when every list came', async () => {
    const ran = await run(await owedCopy(), { holds: [mail('m1', 'Inbox')], news: {}, inside }, top);

    expect(remarkOf(ran)).toContain('Nothing was missing.');
    expect(remarkOf(ran)).not.toContain('In the folders that it read:');
  });

  it('is at its end when the nested folder that is known is gone', async () => {
    const files = await owedCopy();
    const gone: MailReaderError = { kind: 'permanent', status: 404, message: 'not found' };

    const ran = await run(files, { holds: [mail('m1', 'Inbox')], news: {}, inside, unlisted: { Projects: DENIED }, refuse: { Alpha: gone } }, top);

    expect(ran.outcome.ok && ran.outcome.value.notes.failed.map((note) => note.path)).toEqual(['folder Projects']);
    expect(JSON.parse(files.written.get(STATE) ?? '{}')).toMatchObject({ lostMailSearched: true });
  });

  it('is not at its end when a folder that a list of this run named is not found', async () => {
    const files = await owedCopy();
    const gone: MailReaderError = { kind: 'permanent', status: 404, message: 'not found' };

    const ran = await run(files, { holds: [mail('m1', 'Inbox')], news: {}, inside, refuse: { Alpha: gone } }, top);

    expect(ran.outcome.ok && ran.outcome.value.notes.failed.map((note) => note.path)).toContain('folder Alpha');
    expect(JSON.parse(files.written.get(STATE) ?? '{}').lostMailSearched).toBeUndefined();
  });
});
