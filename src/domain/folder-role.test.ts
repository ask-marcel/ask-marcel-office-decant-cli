import { describe, expect, it } from 'bun:test';
import { folderRoles, parseFolderRoles, roleOf } from './folder-role.ts';
import { messageRows } from './mail-meta.ts';
import { emptyMailboxState, parseMailboxState, withThread } from './mail-state.ts';
import type { MailboxState } from './mail-state.ts';
import { messageRecordOf } from './message-record.ts';

const KNOWN = { deletedItems: 'AAMk-bin', junkEmail: 'AAMk-junk' };

describe('the role of a mail folder', () => {
  it('is that of the trash or the junk it is, or that it sits in at any depth, and none for each other folder', () => {
    const parents = { 'AAMk-old': 'AAMk-bin', 'AAMk-older': 'AAMk-old', 'AAMk-spam': 'AAMk-junk', 'AAMk-client': 'AAMk-inbox' };

    expect(folderRoles(KNOWN, parents)).toStrictEqual({ 'AAMk-bin': 'deleted', 'AAMk-junk': 'junk', 'AAMk-old': 'deleted', 'AAMk-older': 'deleted', 'AAMk-spam': 'junk' });
  });

  it('is none for every folder while neither id is known', () => {
    expect(folderRoles(undefined, { 'AAMk-old': 'AAMk-bin' })).toStrictEqual({});
    expect(folderRoles({ junkEmail: 'AAMk-junk' }, { 'AAMk-old': 'AAMk-bin' })).toStrictEqual({ 'AAMk-junk': 'junk' });
  });

  it('is empty for a folder that has none, and not given at all before the folders were read', () => {
    expect(roleOf({ 'AAMk-bin': 'deleted' }, 'AAMk-bin')).toStrictEqual({ folder_role: 'deleted' });
    expect(roleOf({ 'AAMk-bin': 'deleted' }, 'AAMk-inbox')).toStrictEqual({ folder_role: '' });
    expect(roleOf(undefined, 'AAMk-bin')).toStrictEqual({});
  });

  it('is read back from the state, a word that is no role left out', () => {
    expect(parseFolderRoles({ a: 'deleted', b: 'junk', c: 'archive', d: 3 })).toStrictEqual({ folderRoles: { a: 'deleted', b: 'junk' } });
    expect(parseFolderRoles(undefined)).toStrictEqual({});
    expect(parseFolderRoles('deleted')).toStrictEqual({});
    const parsed = parseMailboxState({ ...emptyMailboxState(), folderRoles: { a: 'junk' } });
    expect(parsed.ok && parsed.value.folderRoles).toStrictEqual({ a: 'junk' });
  });
});

describe('the message index gives the role of the folder', () => {
  const inFolder = (folderId: string, folder: string): MailboxState => {
    const message = { id: 'm1', conversationId: 'c1', subject: 'Offsite', received: '2026-12-21T09:00:00Z', hasAttachments: false, to: [], isDeleted: false, folderId };
    const record = { ...messageRecordOf(message, { folder, attachments: [], linked: [] }), folder };
    return withThread(emptyMailboxState(), 't1', {
      folder: 'f',
      conversationIds: ['c1'],
      file: 'f/n.md',
      messageIds: ['m1'],
      lastMessage: '',
      attachments: [],
      inlineImages: [],
      messages: [record],
    });
  };
  const rowOf = (state: MailboxState): unknown => messageRows(state, 'UTC')[0];

  it.each(['Deleted Items', 'Gelöschte Elemente', 'Éléments supprimés', 'Elementos eliminados', '已删除邮件'])('for a mail in %s', (name) => {
    expect(rowOf({ ...inFolder('AAMk-bin', name), folderRoles: folderRoles(KNOWN, {}) })).toMatchObject({ folder: name, folder_role: 'deleted' });
  });

  it('by the id and never by the name: a folder of the person that is called Deleted Items has none', () => {
    expect(rowOf({ ...inFolder('AAMk-own', 'Deleted Items'), folderRoles: folderRoles(KNOWN, {}) })).toMatchObject({ folder: 'Deleted Items', folder_role: '' });
  });

  it('and leaves the field out for a state from before the roles were kept', () => {
    expect(Object.keys(rowOf(inFolder('AAMk-bin', 'Deleted Items')) as object)).not.toContain('folder_role');
  });
});
