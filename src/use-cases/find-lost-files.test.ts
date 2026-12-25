import { describe, expect, it } from 'bun:test';
import type { ThreadRecord } from '../domain/mail-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { findLostFiles } from './find-lost-files.ts';

const ROOT = 'kb/Mailbox';

const thread = (folder: string, inlineImages: ReadonlyArray<string>): ThreadRecord => ({
  folder,
  conversationIds: [folder],
  file: `threads/${folder}/offsite.md`,
  messageIds: [`m-${folder}`],
  lastMessage: '2026-09-08T09:00:00Z',
  attachments: [],
  inlineImages,
});

describe('the look for the lost files of a mailbox', () => {
  it('reads the note of a thread that shows a picture, and no note of the many threads that show none', async () => {
    const files = createFilesFake();
    const read: string[] = [];
    const readText: typeof files.readText = async (path) => {
      read.push(path);
      return files.readText(path);
    };

    const lost = await findLostFiles({ files: { ...files, readText }, kbRoot: 'kb' }, ROOT, { plain: thread('plain', []), shown: thread('shown', ['_inline/logo.png']) });

    expect(read).toEqual([`${ROOT}/threads/shown/offsite.md`]);
    expect(lost.size).toBe(0);
  });
});
