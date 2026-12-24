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
});
