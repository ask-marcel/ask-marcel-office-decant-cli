import { describe, expect, it } from 'bun:test';
import { emptyChatsState } from './chat-state.ts';
import type { ChatRecord, ChatsState, DayRecord } from './chat-state.ts';
import { cardsOf, chatsAskedAgain, isRepaired, lacksPart, threadsAskedAgain } from './cut-files.ts';
import { emptyMailboxState } from './mail-state.ts';
import type { MailboxState, ThreadRecord } from './mail-state.ts';

const QUOTED = 'Yes.\n\n[Quoted reply chain removed — pass --keep-quoted true to include it]\n';
const TABLE = "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the guard_";
const MAIL = 'kb/Mailbox/threads/t1/_attachments/Talk.msg.md';
const LINKED = 'kb/Mailbox/threads/t1/_linked/Seats.csv.md';

describe('the cards that lack a part of their file', () => {
  it('are looked for beside the files that a message carried, linked or shared, each one time', () => {
    const inside = 'kb/Mailbox/threads/t1/_attachments/Old.zip/Talk.msg.md';

    expect(cardsOf([MAIL, MAIL, LINKED, inside, 'kb/Mailbox/threads/t1/_attachments/Talk.msg', 'kb/Mailbox/threads/t1/note.md'])).toEqual([MAIL, LINKED]);
  });

  it('leave out the card of a zip that is on the disk, whose files are made whole from there', () => {
    const [folder, card] = ['kb/_attachments/Old', 'kb/_attachments/Old.zip.md'];

    expect(cardsOf([card, `${folder}/Old.zip`, `${folder}/Talk.msg.md`])).toStrictEqual([]);
    expect(cardsOf([card, `${folder}/Talk.msg.md`])).toEqual([card]);
  });

  it.each([
    ['a mail that is not on the disk', 'Talk.msg', QUOTED, false, true],
    ['a mail that is on the disk and could not be read there', 'Talk.msg', QUOTED, true, true],
    ['a CSV that is not on the disk', 'Seats.csv', TABLE, false, true],
    ['a workbook that is beside its card', 'Seats.xlsx', TABLE, true, false],
    ['a zip that is not on the disk', 'Old.zip', QUOTED, false, true],
    ['a saved mail, whose lost files no card shows', 'Talk.eml', 'Yes.', false, true],
    ['a saved mail whose name is in capitals', 'Loud.EML', 'Yes.', false, true],
    ['a file with its whole text', 'Talk.msg', 'Yes.', false, false],
  ])('%s', (_, name, text, isHeld, expected) => {
    expect(lacksPart(`kb/_attachments/${name}.md`, text, new Set(isHeld ? [`kb/_attachments/${name}`] : []))).toBe(expected);
  });

  it('are of a meeting only when they say so: of a saved mail in one, nothing was lost', () => {
    const card = 'kb/Calendar/2026-09-12/Offsite.attachments/Talk.eml.md';

    expect(cardsOf([card])).toEqual([card]);
    expect([lacksPart(card, 'Yes.', new Set()), lacksPart(card, QUOTED, new Set())]).toEqual([false, true]);
  });
});

describe('a card that was asked for again', () => {
  const head = (day: string): string => `---\nread: ${day}\n---\n\n`;

  const card = 'kb/_linked/Talk.eml.md';
  const NONE = { before: [], now: [] };
  const RAW = '**Subject:** Talk\n\n<html><body><p>Hello</p></body></html>';

  it.each([
    ['has its whole text now', QUOTED, 'Yes.\n\n> Shall we meet?', true],
    ['has the same words', RAW, RAW, false],
    ['has other words, but showed no loss before', 'Yes.', 'Yes.\n\n- Plan.pdf', false],
    ['still lacks the mails it quotes', TABLE, QUOTED, false],
    ['still leads to the file for its table', TABLE, '_This sheet is too large for this note. Open the file itself to read it._', false],
    ['leads to the table beside it', TABLE, '_This sheet is too large for this note. Open the file beside this note to read it._', true],
  ])('%s', (_, before, now, expected) => {
    expect(isRepaired({ card, before: head('a') + before, now: head('b') + now }, NONE)).toBe(expected);
  });

  it.each([
    ['attached', '---\nattachment_of: t1\n---\n\n# Talk.eml\n\nCarried by Jane Doe on 2026-12-23.\n\n'],
    ['linked', '---\nlinked_from: t1\n---\n\n# Talk.eml\n\nPointed at on 2026-12-23.\n\n'],
  ])('was %s with its raw HTML and can be read now', (_, start) => {
    expect(isRepaired({ card, before: start + RAW, now: `${start}Hello` }, NONE)).toBe(true);
  });

  it.each([
    ['one more note of a file', ['kb/_linked/Talk/Plan.docx.md'], false],
    ['one more picture of a file', ['kb/_linked/Talk/Plan.docx.media/image-01.png'], false],
    ['one more file', ['kb/_linked/Talk/Seats.csv'], true],
    ['the same files', [], false],
    ['one more file of another card', ['kb/_linked/Talk two/Seats.csv'], false],
  ])('has the same words and %s', (_, more, expected) => {
    const before = ['kb/_linked/Talk/Plan.docx'];

    expect(isRepaired({ card, before: 'Yes.', now: 'Yes.' }, { before, now: [...before, ...more] })).toBe(expected);
  });
});

const thread = (over: Partial<ThreadRecord> = {}): ThreadRecord => ({
  folder: 't1',
  conversationIds: ['c1'],
  file: 'threads/t1/note.md',
  messageIds: ['m1'],
  lastMessage: '2026-05-12T09:31:00Z',
  attachments: [],
  inlineImages: [],
  form: 1,
  ...over,
});

const mailbox = (threads: Readonly<Record<string, ThreadRecord>>): MailboxState => ({
  ...emptyMailboxState(),
  threads,
  attachments: {
    h1: { name: 'Talk.msg', paths: [MAIL], primary: MAIL, media: [] },
    h2: { name: 'Plan.docx', paths: ['kb/Plan.docx.md'], primary: 'kb/Plan.docx.md', media: [] },
  },
  retry: { t1: { attempts: 3, reason: 'refused' }, t2: { attempts: 2, reason: 'busy' } },
});

describe('the threads of these cards', () => {
  it('are written again with new tries, and every other thread stays', () => {
    const state = mailbox({ t1: thread({ files: [MAIL] }), t2: thread({ files: ['kb/Mailbox/threads/t2/_attachments/Plan.docx.md'] }) });
    const asked = threadsAskedAgain(state, new Set([MAIL]));

    expect(asked.threads['t1']?.form).toBeUndefined();
    expect(asked.threads['t2']).toEqual(thread({ files: ['kb/Mailbox/threads/t2/_attachments/Plan.docx.md'] }));
    expect(asked.attachments['h1']?.lost).toBe('an earlier version left out a part of its text');
    expect(asked.attachments['h2']).toEqual(state.attachments['h2']);
    expect(asked.retry).toEqual({ t2: { attempts: 2, reason: 'busy' } });
  });

  it('ask again for a saved mail, which is stored in a folder beside its card', () => {
    const card = 'kb/Mailbox/threads/t1/_attachments/Talk.eml.md';
    const primary = 'kb/Mailbox/threads/t1/_attachments/Talk/Talk.eml.md';
    const state: MailboxState = { ...mailbox({ t1: thread({ files: [card, primary] }) }), attachments: { h1: { name: 'Talk.eml', paths: [primary], primary, media: [] } } };

    expect(threadsAskedAgain(state, new Set([card])).attachments['h1']?.lost).toContain('left out');
  });

  it('are known by their attachments when an older version kept no list of their files', () => {
    expect(threadsAskedAgain(mailbox({ t1: thread({ attachments: [MAIL] }) }), new Set([MAIL])).threads['t1']?.form).toBeUndefined();
  });

  it.each([
    ['only the linked file of the card', { i1: 'Seats.csv', i2: 'Plan.docx' }, LINKED, { i2: 'v2' }],
    ['every linked file when no name tells the card', { i1: 'A long name of seats.csv', i2: 'Plan.docx' }, LINKED, {}],
    ['every linked file when no names were kept', undefined, LINKED, {}],
    ['no linked file for the card of an attached one', { i1: 'Seats.csv', i2: 'Plan.docx' }, MAIL, { i1: 'v1', i2: 'v2' }],
  ])('pull %s again', (_, links, card, versions) => {
    const state = mailbox({ t1: thread({ files: [card], links, linkedVersions: { i1: 'v1', i2: 'v2' } }) });

    expect(threadsAskedAgain(state, new Set([card])).threads['t1']?.linkedVersions).toEqual(versions);
  });
});

describe('the days of a chat with these cards', () => {
  const CARD = 'kb/Chats/Offsite/2026-12-20/_linked/Seats.csv.md';
  const day = (over: Partial<DayRecord> = {}): DayRecord => ({ file: 'kb/a.md', hash: 'h', messages: 1, ...over });
  const chat = (days: ChatRecord['days']): ChatRecord => ({ name: 'Offsite', folder: 'Offsite', kind: 'group', lastMessageAt: '2026-12-21T09:00:00Z', days });
  const chats = (retry?: ChatsState['retry']): ChatsState => ({
    ...emptyChatsState(),
    chats: { c1: chat({ '2026-12-20': day({ held: [CARD], links: { i1: 'Seats.csv' }, versions: { i1: 'v1' } }), '2026-12-21': day() }), c2: chat({ '2026-12-20': day() }) },
    ...(retry === undefined ? {} : { retry }),
  });

  it('are made again, and every other day and chat stays', () => {
    const state = chats({ c1: { attempts: 3, version: 'v', name: 'Offsite', reason: 'refused' }, c2: { attempts: 1, version: 'v', name: 'Offsite', reason: 'busy' } });
    const asked = chatsAskedAgain(state, new Set([CARD]));

    expect(asked.chats['c1']).toMatchObject({ lastMessageAt: '', days: { '2026-12-20': { hash: '', versions: {} }, '2026-12-21': day() } });
    expect(asked.chats['c2']).toEqual(chat({ '2026-12-20': day() }));
    expect(asked.retry).toEqual({ c2: { attempts: 1, version: 'v', name: 'Offsite', reason: 'busy' } });
  });

  it('are made again in a state with no tries', () => {
    expect(chatsAskedAgain(chats(), new Set([CARD])).retry).toBeUndefined();
  });
});
