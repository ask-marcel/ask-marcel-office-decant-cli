import { describe, expect, it } from 'bun:test';
import { emptyChatsState } from './chat-state.ts';
import type { ChatsState } from './chat-state.ts';
import { emptyMailboxState } from './mail-state.ts';
import type { MailboxState, ThreadRecord } from './mail-state.ts';
import { chatsWithBrought, picturelessIn, picturesMarkOf, threadsWithBrought } from './brought-pictures.ts';

const BOOK = 'threads/a/_attachments/Costs.xlsx';
const CARD = `${BOOK}.md`;
const PICTURE = `${BOOK}.media/image-01.png`;
const BROUGHT = new Map([[CARD, [PICTURE]]]);

describe('the files that can lack their pictures', () => {
  it('are a workbook and a PDF of a message, with their card and with no picture', () => {
    const scan = 'threads/a/_linked/Scan.pdf';
    const macros = 'threads/a/_linked/B.xlsm';
    const others = [
      'threads/a/_linked/NoCard.xlsx',
      'threads/a/_attachments/C.docx',
      'threads/a/_attachments/C.docx.md',
      'threads/a/_attachments/None',
      'threads/a/_attachments/None.md',
    ];

    expect(picturelessIn([BOOK, CARD, scan, `${scan}.md`, macros, `${macros}.md`, ...others])).toStrictEqual([
      { file: BOOK, card: CARD, kind: 'workbook' },
      { file: scan, card: `${scan}.md`, kind: 'pdf' },
      { file: macros, card: `${macros}.md`, kind: 'workbook' },
    ]);
    expect(picturelessIn([BOOK, CARD, PICTURE])).toStrictEqual([]);
  });

  it('are not one of a library, nor one that came out of an attached zip', () => {
    const elsewhere = ['Site/Documents/Costs.xlsx', 'threads/a/_attachments/Pack.zip.files/Costs.xlsx'];

    expect(picturelessIn(elsewhere.flatMap((file) => [file, `${file}.md`]))).toStrictEqual([]);
  });
});

describe('the records of the files that the pictures were brought for', () => {
  const thread = (files?: ReadonlyArray<string>): ThreadRecord => ({
    folder: 'a',
    conversationIds: ['c'],
    file: 'threads/a/note.md',
    messageIds: ['m'],
    lastMessage: '2026-05-12T09:31:00Z',
    attachments: [],
    inlineImages: [],
    ...(files !== undefined && { files }),
  });

  it('name them one time, in the conversation, the attachment and the linked file', () => {
    const attached = (media: ReadonlyArray<string>, card = CARD): MailboxState['attachments'][string] => ({ name: 'Costs.xlsx', paths: [card], primary: card, media });
    const state: MailboxState = {
      ...emptyMailboxState(),
      threads: { t1: thread([BOOK, CARD]), t2: thread([BOOK, CARD, PICTURE]), t3: thread(['other.md']), t4: thread() },
      attachments: { h1: attached(['old.png']), h2: attached([PICTURE]), h3: attached(['old.png'], 'other.md') },
      linked: { i1: { paths: [CARD] } },
    };
    const next = threadsWithBrought(state, BROUGHT);

    expect(Object.values(next.threads).map((one) => one.files)).toStrictEqual([[BOOK, CARD, PICTURE], [BOOK, CARD, PICTURE], ['other.md'], undefined]);
    expect(next.threads['t4']).not.toHaveProperty('files');
    expect(Object.values(next.attachments).map((one) => [one.name, one.paths, one.media])).toStrictEqual([
      ['Costs.xlsx', [CARD, PICTURE], ['old.png', PICTURE]],
      ['Costs.xlsx', [CARD, PICTURE], [PICTURE]],
      ['Costs.xlsx', ['other.md'], ['old.png']],
    ]);
    expect(next.linked).toStrictEqual({ i1: { paths: [CARD, PICTURE] } });
    expect({ ...next, threads: {}, attachments: {}, linked: {} }).toStrictEqual(emptyMailboxState());
  });

  it('name them in the day of a chat, and a day that recorded no files stays so', () => {
    const day = { file: 'Chats/a/2026-12-20.md', hash: 'h', messages: 1 };
    const chat = { name: 'a', folder: 'a', kind: 'group', lastMessageAt: '2026-12-20T18:00:00Z', days: { a: { ...day, held: [CARD] }, b: day } } as const;
    const state: ChatsState = { ...emptyChatsState(), chats: { c1: chat } };

    expect(chatsWithBrought(state, BROUGHT)).toStrictEqual({ ...state, chats: { c1: { ...chat, days: { a: { ...day, held: [CARD, PICTURE] }, b: day } } } });
  });
});

describe('the mark of a source whose pictures were looked for', () => {
  it('reads back whole, done or with the cards that are left', () => {
    expect(picturesMarkOf({ picturesBrought: true })).toEqual({ picturesBrought: true });
    expect(picturesMarkOf({ picturesOwed: { tries: 1, cards: ['a.md'] } })).toEqual({ picturesOwed: { tries: 1, cards: ['a.md'] } });
  });

  it.each([
    ['nothing', {}],
    ['a mark that is no yes', { picturesBrought: 'yes' }],
    ['a list in the place of the record', { picturesOwed: ['a.md'] }],
    ['no record', { picturesOwed: null }],
    ['no number of tries', { picturesOwed: { cards: ['a.md'] } }],
    ['no list of cards', { picturesOwed: { tries: 1, cards: 'a.md' } }],
  ])('is no mark with %s, so the pass starts from its beginning', (_, raw) => {
    expect(picturesMarkOf(raw)).toStrictEqual({});
  });

  it('reads back the files that no report named yet, also beside a mark that is done, and drops what is no entry', () => {
    const large = { path: 'a.xlsx', reason: 'large' };

    expect(picturesMarkOf({ picturesBrought: true, picturesToName: { skipped: [large, null, 'a', { path: 'b' }, { reason: 'c' }], givenUp: 7 } })).toStrictEqual({
      picturesBrought: true,
      picturesToName: { skipped: [large], givenUp: [] },
    });
    expect(picturesMarkOf({ picturesToName: { givenUp: [large] } })).toStrictEqual({ picturesToName: { skipped: [], givenUp: [large] } });
    expect(picturesMarkOf({ picturesToName: { skipped: [large], givenUp: [large] } })).toStrictEqual({ picturesToName: { skipped: [large], givenUp: [large] } });
    expect([null, 'x', { skipped: [], givenUp: [] }].map((picturesToName) => picturesMarkOf({ picturesToName }))).toStrictEqual([{}, {}, {}]);
  });

  it('drops a card that is no path', () => {
    expect(picturesMarkOf({ picturesOwed: { tries: 2, cards: ['a.md', 7] } })).toEqual({ picturesOwed: { tries: 2, cards: ['a.md'] } });
  });
});
