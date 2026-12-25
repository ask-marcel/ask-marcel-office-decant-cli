import { describe, expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { message } from '../test-helpers/repair-world.ts';
import { writeCards } from './thread-documents.ts';
import { writeLinkCards } from './thread-links.ts';
import type { LinkedTally } from './thread-links.ts';

const HERE = 'kb/Mailbox/threads/a';
const REFUSED = { kind: 'write-failed', path: '', message: 'the disk is full' } as const;

const deps = (isFull: boolean): Parameters<typeof writeLinkCards>[0] & Parameters<typeof writeCards>[0] => ({
  reader: { sharepointLinks: async () => ok([]) },
  drive: createDriveReaderFake({}),
  convertFile: async () => ({ kind: 'failed', reason: 'not asked' }),
  files: createFilesFake(isFull ? { failWriteWith: REFUSED } : {}),
  logger: createLoggerFake(),
  sourceName: 'Mailbox',
  timezone: 'UTC',
});

describe('the card of a file that a mail carried, when the disk refuses it', () => {
  const card = `${HERE}/_attachments/Talk.eml.md`;
  const attachment = { id: 'a1', name: 'Talk.eml', kind: 'file' as const, contentType: '', size: 10, isInline: false, contentId: '' };
  const write = async (isFull: boolean, held?: ReadonlyArray<string>): ReturnType<typeof writeCards> =>
    writeCards(deps(isFull), { threadId: 't1', here: HERE, folder: `${HERE}/_attachments`, held }, [{ message, body: '' }], {
      m1: [{ attachment, asName: 'Talk.eml', paths: [] }],
    });

  it('is named, and stays one of the thread only when the thread held it', async () => {
    expect(await write(true, [card])).toEqual({ paths: [card], failed: [{ path: 'Talk.eml', reason: 'write-failed: the disk is full', messageId: 'm1' }] });
    for (const held of [[], undefined])
      expect(await write(true, held)).toEqual({ paths: [], failed: [{ path: 'Talk.eml', reason: 'write-failed: the disk is full', messageId: 'm1' }] });
    expect(await write(false, [card])).toEqual({ paths: [card], failed: [] });
  });
});

describe('the card of a file that a mail or a chat links to, when the disk refuses it', () => {
  const card = `${HERE}/_linked/Talk.eml.md`;
  const link = (itemId: string, name: string): LinkedTally['referenced'][number] => ({
    link: { url: `https://contoso.sharepoint.com/${name}`, driveId: 'd1', itemId, name },
    messageId: 'm1',
    received: message.received,
    asName: name,
    paths: [],
    held: name === 'Kept.eml',
  });
  const earlier = { path: 'Other.eml', reason: 'busy' };
  const links: LinkedTally = {
    ...{ paths: [], linked: {}, skipped: [], unread: [], unlisted: [], refused: [], names: {} },
    referenced: [link('i1', 'Talk.eml'), link('i2', 'Kept.eml')],
    failed: [earlier],
    versions: { 'd1:i1': 'v1', 'd1:i2': 'v1' },
  };
  const kept = `${HERE}/_linked/Kept.eml.md`;
  const said = { path: 'Talk.eml', reason: 'write-failed: the disk is full', messageId: 'm1', url: 'https://contoso.sharepoint.com/Talk.eml' };

  it('is named and loses its version, and stays one of the thread only when the thread held it', async () => {
    const without = { ...links, versions: { 'd1:i2': 'v1' }, failed: [earlier, said] };
    expect(await writeLinkCards(deps(true), 't1', HERE, links, [card])).toEqual({ cards: [card, kept], links: without });
    for (const held of [[], undefined]) expect(await writeLinkCards(deps(true), 't1', HERE, links, held)).toEqual({ cards: [kept], links: without });
    const failedBefore = { ...links, failed: [{ ...said, reason: 'busy' }] };
    expect((await writeLinkCards(deps(true), 't1', HERE, failedBefore, [])).links.failed).toEqual(failedBefore.failed);
    expect(await writeLinkCards(deps(false), 't1', HERE, links, [card])).toEqual({ cards: [card, kept], links });
  });
});
