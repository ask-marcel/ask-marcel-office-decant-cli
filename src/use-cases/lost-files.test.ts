import { describe, expect, it } from 'bun:test';
import { emptyGroupState, parseGroupState, serializeGroupState } from '../domain/group-state.ts';
import type { GroupState } from '../domain/group-state.ts';
import { emptyMailboxState, parseMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { MailboxState, ThreadRecord } from '../domain/mail-state.ts';
import { ok } from '../domain/result.ts';
import { renderThreadCard } from '../domain/thread-card.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createBringPictures } from './bring-pictures.ts';
import type { BringPictures } from './bring-pictures.ts';

const MAIL_STATE = 'kb/Mailbox/.sync-state.json';
const GROUP_STATE = 'kb/Group inboxes/Leads/.sync-state.json';
const SENT = '2026-09-08T09:00:00Z';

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

const HERE = 'kb/Mailbox/threads/t';
const NOTE = 'threads/t/offsite.md';
const CARD = `${HERE}/_attachments/Budget.docx.md`;
const LINKED = `${HERE}/_linked/Plan.docx.md`;

const cardSaying = (note: string, sender?: string): string =>
  renderThreadCard({ threadId: 't1', messageId: 'm1', filename: 'Budget.docx', received: SENT, zone: 'UTC', note, ...(sender === undefined ? {} : { sender }) });

const REFUSED = cardSaying('throttled: busy', 'Jane Doe');

const record = (over: Partial<ThreadRecord> = {}): ThreadRecord => ({
  folder: 't',
  conversationIds: ['c1'],
  file: NOTE,
  messageIds: ['m1'],
  lastMessage: SENT,
  attachments: [],
  inlineImages: [],
  files: [CARD],
  subject: 'RE: Offsite',
  ...over,
});

const owed = (reason: string): MailboxState['retry'] => ({ t1: { attempts: 3, reason: `${NOTE}: ${reason}`, asked: '1970-01-01' } });

type Disk = { readonly thread?: ThreadRecord; readonly state?: Partial<MailboxState>; readonly texts?: Readonly<Record<string, string>>; readonly runs?: ReadonlyArray<string> };

const afterPass = async ({ thread = record(), state = {}, texts = {}, runs = [] }: Disk): Promise<MailboxState> => {
  const before = serializeMailboxState({ ...emptyMailboxState(), threads: { t1: thread }, ...state });
  const files = createFilesFake({ directories: { 'kb/_runs': runs }, texts: { [MAIL_STATE]: before, ...texts } });
  await passOver(files).mailbox(MAIL_STATE);
  const after = parseMailboxState(JSON.parse(files.written.get(MAIL_STATE) ?? ''));
  if (!after.ok) throw new Error(after.error.message);
  return after.value;
};

describe('what the disk says of a file that version 0.3.0 gave up', () => {
  it.each([
    ['an attachment', { texts: { [CARD]: REFUSED } }, 'Budget.docx: throttled: busy'],
    ['an attachment with no sender', { texts: { [CARD]: cardSaying('write-failed: disk full') } }, 'Budget.docx: write-failed: disk full'],
    [
      'a linked file',
      { thread: record({ files: [LINKED] }), texts: { [LINKED]: '---\nlinked_from: t1\n---\n\n# Plan.docx\n\nPointed at on 2026-09-08. transient: timeout\n' } },
      'Plan.docx: transient: timeout',
    ],
    ['the second of two cards', { thread: record({ files: [LINKED, CARD] }), texts: { [CARD]: REFUSED } }, 'Budget.docx: throttled: busy'],
  ])('is read from the card of %s', async (_, disk, reason) => {
    const after = await afterPass(disk);

    expect(after.retry).toEqual(owed(reason));
    expect(after.titles).toEqual({ t1: 'Offsite' });
  });

  it.each([
    ['a file above the size limit', { texts: { [CARD]: cardSaying('larger than the 20 MB cap') } }],
    ['a file nobody here can open', { texts: { [CARD]: cardSaying('no access: you cannot open it at the source') } }],
    [
      'a file that came',
      { texts: { [CARD]: renderThreadCard({ threadId: 't1', messageId: 'm1', filename: 'Budget.docx', received: SENT, zone: 'UTC', body: 'throttled: busy' }) } },
    ],
    [
      'a file that came and quotes such a card',
      {
        texts: { [CARD]: renderThreadCard({ threadId: 't1', messageId: 'm1', filename: 'Budget.docx', received: SENT, zone: 'UTC', body: REFUSED.slice(REFUSED.indexOf('# ')) }) },
      },
    ],
    ['a file among those that came', { thread: record({ attachments: [CARD] }), texts: { [CARD]: REFUSED } }],
    ['a document inside an archive', { thread: record({ files: [`${HERE}/_attachments/Old/Budget.docx.md`] }), texts: { [`${HERE}/_attachments/Old/Budget.docx.md`]: REFUSED } }],
    ['a card that is not there', {}],
    ['a thread that keeps no list of its files', { thread: record({ files: undefined }), texts: { [CARD]: REFUSED } }],
    ['a copy whose first look has begun', { state: { picturesOwed: { tries: 1, cards: [] } }, texts: { [CARD]: REFUSED } }],
    ['a copy that was looked through before', { state: { picturesBrought: true }, texts: { [CARD]: REFUSED } }],
  ])('is not said by %s', async (_, disk) => {
    expect((await afterPass(disk)).retry).toStrictEqual({});
  });

  it('leaves the entry that a thread has already', async () => {
    const retry = { t1: { attempts: 1, reason: 'known' } };

    expect((await afterPass({ state: { retry }, texts: { [CARD]: REFUSED } })).retry).toEqual(retry);
  });

  it('names a thread with no subject by nothing', async () => {
    const after = await afterPass({ thread: record({ subject: undefined }), texts: { [CARD]: REFUSED } });

    expect(after.retry).toEqual(owed('Budget.docx: throttled: busy'));
    expect(after.titles).toStrictEqual({});
  });
});

const row = (over: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify({ list: 'given-up', place: NOTE, item: 'message m1', message: 'could not list what it carried: busy', ...over });

const problems = (run: string, ...rows: ReadonlyArray<string>): Readonly<Record<string, string>> => ({ [`kb/_runs/${run}/problems.jsonl`]: `${rows.join('\n')}\n` });

describe('a message whose list of files version 0.3.0 gave up', () => {
  it('is found in the problem file of the run, the first one that names its note', async () => {
    const texts = { ...problems('2', row({ list: 'failed', item: 'no' }), row({ place: 'threads/other/x.md', item: 'no' }), row()), ...problems('3', row({ item: 'later' })) };

    expect((await afterPass({ runs: ['1', '2', '3'], texts })).retry).toEqual(owed('message m1: could not list what it carried: busy'));
  });

  it('is named by the card of a file when there is one', async () => {
    expect((await afterPass({ runs: ['2'], texts: { ...problems('2', row()), [CARD]: REFUSED } })).retry).toEqual(owed('Budget.docx: throttled: busy'));
  });

  it.each([['not json'], ['null'], ['"text"'], [row({ place: null })], [row({ item: 1 })], [row({ message: undefined })]])('is not read from the line %s', async (line) => {
    expect((await afterPass({ runs: ['2'], texts: problems('2', line) })).retry).toStrictEqual({});
  });

  it('is found for a group inbox too', async () => {
    const before: GroupState = { ...emptyGroupState('g1', 'Leads'), threads: { t1: record() } };
    const files = createFilesFake({ directories: { 'kb/_runs': ['2'] }, texts: { [GROUP_STATE]: serializeGroupState(before), ...problems('2', row()) } });

    await passOver(files).group(GROUP_STATE);

    const after = parseGroupState(JSON.parse(files.written.get(GROUP_STATE) ?? ''));
    expect(after).toMatchObject({ ok: true, value: { picturesBrought: true, retry: owed('message m1: could not list what it carried: busy') } });
  });
});
