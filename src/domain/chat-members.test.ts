import { describe, expect, it } from 'bun:test';
import type { Chat } from './chat.ts';
import { chatMembers, chatName, parseChat } from './chat.ts';

describe('a member of a chat without a name', () => {
  const others = [{ objectId: 'u-1', displayName: null, email: 'jane@example.com' }, { mri: '8:orgid:u-2' }, { mri: '8:orgid:u-3', displayName: 'Li Wei' }];
  const chatOf = (members: ReadonlyArray<unknown>): Chat | undefined => parseChat({ id: '19:aaa111@thread.v2', members }, 'u-me');

  it('is listed by mail address, else by id, and an id does not name the chat', () => {
    const chat = chatOf(others);

    expect(chat && chatMembers(chat)).toEqual(['jane@example.com', 'Li Wei', 'u-2']);
    expect(chat && chatName(chat)).toBe('jane@example.com, Li Wei');
  });

  it('is not listed when it is the person who is signed in, or when nothing says who it is', () => {
    const chat = chatOf([{ mri: '8:orgid:u-me' }, { objectId: 'u-me', displayName: 'Me' }, { role: 'Admin' }]);

    expect(chat && chatMembers(chat)).toStrictEqual([]);
    expect(chat && chatName(chat)).toBe('Unnamed chat');
  });

  it('is not listed when only one of the two ids is of the person who is signed in, in small or capital letters', () => {
    const chat = chatOf([{ mri: '8:orgid:U-ME' }, { objectId: 'U-Me', displayName: 'Me' }, { objectId: 'u-9', mri: '8:orgid:u-me' }, { objectId: 'u-me', mri: '8:orgid:u-9' }]);

    expect(chat && chatMembers(chat)).toStrictEqual([]);
  });

  it('is not listed when the id of the person who is signed in came in capital letters', () => {
    const chat = parseChat({ id: '19:aaa111@thread.v2', members: [{ mri: '8:orgid:u-me' }] }, 'U-ME');

    expect(chat && chatMembers(chat)).toStrictEqual([]);
  });

  it('is listed by the id of Microsoft 365 when the other id is not the same', () => {
    const chat = chatOf([{ objectId: 'u-1', mri: '8:orgid:u-2' }]);

    expect(chat && chatMembers(chat)).toEqual(['u-1']);
  });

  it('is listed with everybody else when nobody could say who is signed in', () => {
    const chat = parseChat({ id: '19:aaa111@thread.v2', members: [{ mri: '8:orgid:u-me' }, { role: 'Admin' }, { objectId: 'u-1', displayName: 'Li Wei' }] }, undefined);

    expect(chat && chatMembers(chat)).toEqual(['Li Wei', 'u-me']);
  });
});
