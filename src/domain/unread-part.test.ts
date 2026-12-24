import { describe, expect, it } from 'bun:test';
import { parsePostsDelta } from './channel-post.ts';
import { siteAccessOf } from './site-members.ts';
import { parseTodoTask } from './todo-task.ts';
import { unreadPartOf } from './unread-part.ts';

const GONE = { reason: 'not found', busy: false };

describe('the mark of an entry that did not come whole', () => {
  it('is read with its reason, and is busy only when it says so', () => {
    expect(unreadPartOf({ askMarcelUnreadPart: GONE })).toEqual(GONE);
    expect(unreadPartOf({ askMarcelUnreadPart: { reason: 'later', busy: true } })).toEqual({ reason: 'later', busy: true });
    expect(unreadPartOf({ askMarcelUnreadPart: { reason: 'later', busy: 'yes' } })).toEqual({ reason: 'later', busy: false });
  });

  it('is not there when the entry or the mark is damaged or missing', () => {
    for (const entry of [undefined, null, 'text', 7, {}, { askMarcelUnreadPart: undefined }, { askMarcelUnreadPart: null }, { askMarcelUnreadPart: 'text' }]) {
      expect(unreadPartOf(entry)).toBeUndefined();
    }
    expect(unreadPartOf({ askMarcelUnreadPart: { busy: true } })).toBeUndefined();
    expect(unreadPartOf({ askMarcelUnreadPart: { reason: 7, busy: true } })).toBeUndefined();
  });

  it('comes with a post in place of its messages, and with a task beside its steps', () => {
    const post = { id: 'p1', messageType: 'message', createdDateTime: '2026-09-01T09:00:00Z', replies: [], askMarcelUnreadPart: GONE };
    const task = { id: 't1', title: 'Book the room', checklistItems: [] };

    const [unread] = parsePostsDelta({ value: [post] }).posts;
    expect(unread?.unread).toEqual(GONE);
    expect(unread).not.toHaveProperty('messages');
    expect(parsePostsDelta({ value: [{ ...post, askMarcelUnreadPart: undefined }] }).posts[0]).not.toHaveProperty('unread');
    expect(parseTodoTask({ ...task, askMarcelUnreadPart: GONE })?.unread).toEqual(GONE);
    expect(parseTodoTask(task)).not.toHaveProperty('unread');
  });
});

describe('the grants on the library of a site', () => {
  it('give the name and the roles of a group, and the scope and the roles of a link', () => {
    const grants = [
      { grantedToV2: { siteGroup: { displayName: 'Site Owners' } }, roles: ['owner'] },
      { link: { scope: 'organization' }, roles: ['read'] },
    ];

    expect(siteAccessOf(grants)).toEqual({
      sharePointGroups: [
        { name: 'Site Owners', roles: ['owner'] },
        { name: undefined, roles: ['read'] },
      ],
      sharingLinks: [
        { scope: undefined, roles: ['owner'] },
        { scope: 'organization', roles: ['read'] },
      ],
    });
  });

  it('give nothing for a damaged one, and the others stay', () => {
    const { sharePointGroups, sharingLinks } = siteAccessOf([null, { grantedToV2: null, link: null }, { grantedToV2: { siteGroup: null } }]);

    expect(sharePointGroups).toEqual([{}, {}, {}].map(() => ({ name: undefined, roles: undefined })));
    expect(sharingLinks).toEqual([{}, {}, {}].map(() => ({ scope: undefined, roles: undefined })));
  });
});
