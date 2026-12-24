import { describe, expect, it } from 'bun:test';
import { message } from '../test-helpers/lost-mail-mailbox.ts';
import { conversationsFound, parseLostMail, withPage } from './lost-mail.ts';
import type { FoundMail } from './lost-mail.ts';

const foundMail = (id: string, over: Partial<FoundMail> = {}): FoundMail => ({
  id,
  conversationId: 'conv-a',
  received: '2026-09-08T09:00:00Z',
  subject: 'Budget',
  live: false,
  ...over,
});

describe('the search for lost mail, read back from the state', () => {
  it('is over only when the state says so', () => {
    expect(parseLostMail({ lostMailSearched: true })).toStrictEqual({ lostMailSearched: true });
    expect(parseLostMail({ lostMailSearched: 'yes' })).toStrictEqual({});
    expect(parseLostMail({})).toStrictEqual({});
  });

  it('keeps what is whole and leaves out the rest', () => {
    const search = {
      done: ['sent', 5],
      at: [{ id: 'inbox', next: 'page 2', read: 100 }, { id: 'archive', read: 'many' }, { next: 'page 9' }, 'odd'],
      found: [foundMail('a', { live: true }), { ...foundMail('b'), conversationId: '' }, null, 'odd'],
      told: true,
    };

    expect(parseLostMail({ lostMail: search })).toStrictEqual({
      lostMail: { done: ['sent'], at: [{ id: 'inbox', next: 'page 2', read: 100 }, { id: 'archive' }], found: [foundMail('a', { live: true })], told: true },
    });
  });
});

describe('a page of the search', () => {
  const everything = (): boolean => true;

  it('adds the messages that are lost, and says which are flagged or a draft', () => {
    const page = [message('plain'), message('flagged', { flag: 'flagged' }), message('draft', { isDraft: true }), message('held')];

    const found = withPage([], page, ({ id }) => id !== 'held');

    expect(found.map(({ id, live }) => [id, live])).toEqual([
      ['plain', false],
      ['flagged', true],
      ['draft', true],
    ]);
  });

  it('takes away a message that it says was removed, and adds none that has no conversation', () => {
    const page = [message('a', { isDeleted: true }), message('b', { conversationId: '' }), message('c')];

    expect(withPage([foundMail('a')], page, everything).map(({ id }) => id)).toEqual(['c']);
  });
});

describe('the conversations to ask for', () => {
  it('hold their messages, the oldest first, with the subject of the oldest and the day of the newest', () => {
    const found = [
      foundMail('new', { received: '2026-09-09T09:00:00Z', subject: 'RE: Budget' }),
      foundMail('y', { received: '2026-09-07T09:00:00Z' }),
      foundMail('x', { received: '2026-09-07T09:00:00Z' }),
      foundMail('other', { conversationId: 'conv-b' }),
    ];

    expect(conversationsFound(found)).toStrictEqual({
      'conv-a': { messageIds: ['x', 'y', 'new'], last: '2026-09-09T09:00:00Z', subject: 'Budget', live: false, reason: '' },
      'conv-b': { messageIds: ['other'], last: '2026-09-08T09:00:00Z', subject: 'Budget', live: false, reason: '' },
    });
  });

  it('are live when one of their messages is', () => {
    expect(conversationsFound([foundMail('a', { live: true }), foundMail('b')])['conv-a']?.live).toBe(true);
  });
});
