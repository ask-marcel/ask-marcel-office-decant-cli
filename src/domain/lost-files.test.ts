import { describe, expect, it } from 'bun:test';
import { FIRST_PAGE, cardsWithoutFile, cutList, givenUpRows, lostOnCard, mailboxOwingFiles, owingFiles } from './lost-files.ts';
import { emptyMailboxState } from './mail-state.ts';
import type { ThreadRecord } from './mail-state.ts';

const HERE = 'kb/Mailbox/threads/t';

const thread = (over: Partial<ThreadRecord> = {}): ThreadRecord => ({
  folder: 't',
  conversationIds: ['c1'],
  file: 'threads/t/offsite.md',
  messageIds: ['m1'],
  lastMessage: '2026-09-08T09:00:00Z',
  attachments: [],
  inlineImages: [],
  ...over,
});

const filesUpTo = (count: number): ReadonlyArray<string> => Array.from({ length: count }, (_, at) => `${HERE}/_attachments/Part ${at}.docx.md`);

describe('the card of a file that did not come', () => {
  it.each([
    ['front matter', '---\nthread_id: t1\n---\n\n'],
    ['front matter and more empty lines', '---\nthread_id: t1\n---\n\n\n\n'],
    ['empty lines alone', '\n\n'],
  ])('gives the name and the reason below %s', (_, above) => {
    const card = `${above}# Budget.docx\n\nCarried by Jane Doe on 2026-09-08. throttled: busy\n`;

    expect(lostOnCard(card)).toEqual({ name: 'Budget.docx', reason: 'throttled: busy' });
  });

  it('gives nothing when it holds the text of a file', () => {
    expect(lostOnCard('# Budget.docx\n\nTotal 12\n')).toBeUndefined();
  });

  it('is looked for among the cards alone, not among the pictures of one', () => {
    const card = `${HERE}/_attachments/Budget.docx.md`;

    expect(cardsWithoutFile(thread({ files: [card, `${HERE}/_attachments/Budget.docx.md.png`] }))).toEqual([card]);
  });

  it('is not looked for in a thread that keeps no list of its files', () => {
    expect(cardsWithoutFile(thread({ files: undefined }))).toStrictEqual([]);
  });
});

const ROW = { list: 'given-up', place: 'threads/t/offsite.md', item: 'message m1', message: 'busy' };

describe('the lines of a problem file', () => {
  it('give the note, the file and the reason of each file that was given up', () => {
    const text = `${JSON.stringify(ROW)}\n${JSON.stringify({ ...ROW, list: 'failed' })}\n`;

    expect(givenUpRows(text)).toStrictEqual([{ place: 'threads/t/offsite.md', name: 'message m1', reason: 'busy' }]);
  });

  it.each(['', '{"list":"given', '12', '"text"', 'null'])('give nothing for a line that is no object: %s', (line) => {
    expect(givenUpRows(line)).toStrictEqual([]);
  });

  it.each(['list', 'place', 'item', 'message'])('give nothing for a line whose %s is no text', (field) => {
    expect(givenUpRows(JSON.stringify({ ...ROW, [field]: 7 }))).toStrictEqual([]);
  });
});

describe('a list of files that can have been cut', () => {
  it('is named with what version 0.3.0 did', () => {
    expect(cutList(thread({ attachments: filesUpTo(FIRST_PAGE) }))).toEqual({
      name: 'its files',
      reason: 'version 0.3.0 read only the first page of the list of files, and there are 10 or more',
    });
  });

  it('is not one with fewer files than a page', () => {
    expect(cutList(thread({ attachments: filesUpTo(FIRST_PAGE - 1) }))).toBeUndefined();
  });
});

describe('the entry of a thread that lost a file', () => {
  const lost = new Map([
    ['t1', { name: 'Budget.docx', reason: 'busy' }],
    ['t9', { name: 'Plan.docx', reason: 'busy' }],
  ]);
  const entry = { attempts: 3, asked: '1970-01-01' };
  const retry = { t1: { ...entry, reason: 'threads/t/offsite.md: Budget.docx: busy' }, t9: { ...entry, reason: ': Plan.docx: busy' } };

  it('names no note for a thread that the state does not hold', () => {
    expect(owingFiles({ threads: { t1: thread() }, retry: {} }, lost).retry).toEqual(retry);
  });

  it('gives the mailbox the subject of each thread that the state holds', () => {
    const after = mailboxOwingFiles({ ...emptyMailboxState(), threads: { t1: thread({ subject: 'RE: Offsite' }) } }, lost);

    expect(after.retry).toEqual(retry);
    expect(after.titles).toEqual({ t1: 'Offsite' });
  });
});
