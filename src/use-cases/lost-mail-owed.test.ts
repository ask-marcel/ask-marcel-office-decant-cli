import { describe, expect, it } from 'bun:test';
import { emptyMailboxState, parseMailboxState } from '../domain/mail-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { withLostMailOwed } from './lost-mail-owed.ts';

const STATE = 'kb/Mailbox/.sync-state.json';
const OLD = { version: 1, folders: {}, titles: { t1: 'About "lostMailSearched":' } };
const OWED = { ...OLD, lostMail: { done: [], at: [], found: [] } };

const readWith = async (path: string, text: string): Promise<string> => {
  const read = await withLostMailOwed(createFilesFake({ texts: { [path]: text } })).readText(path);
  return read.ok ? read.value : read.error.message;
};

describe('the state of a mailbox, read from the disk', () => {
  it('is owed the search for lost mail when no version that knows it wrote it', async () => {
    expect(JSON.parse(await readWith(STATE, JSON.stringify(OLD)))).toEqual(OWED);
  });

  it.each([
    ['a mailbox that was searched', STATE, JSON.stringify({ ...OLD, lostMailSearched: true })],
    ['a mailbox in the middle of its search', STATE, JSON.stringify({ ...OLD, lostMail: { done: ['inbox'], at: [], found: [] } })],
    ['another source', 'kb/Calendar/.sync-state.json', JSON.stringify(OLD)],
    ['a text that is no JSON', STATE, '{"version":'],
    ['a JSON that is no state', STATE, '[1]'],
    ['an empty JSON', STATE, 'null'],
  ])('is left as it is for %s', async (_name, path, text) => {
    expect(await readWith(path, text)).toBe(text);
  });

  it('that is not there stays not there', async () => {
    const files = createFilesFake();

    expect(await withLostMailOwed(files).readText(STATE)).toEqual(await files.readText(STATE));
  });
});

describe('the search for lost mail in a state', () => {
  const searchIn = (lostMail: unknown): unknown => {
    const parsed = parseMailboxState({ ...emptyMailboxState(), lostMail });
    return parsed.ok ? parsed.value.lostMail : parsed.error;
  };

  it('is read back whole, and loses only the entries that name nothing', () => {
    const found = { id: 'm1', conversationId: 'c1', received: '2026-01-05T09:00:00Z', subject: 'Budget', live: true };

    expect(
      searchIn({
        done: ['inbox', 3],
        at: [{ id: 'sent', next: 'page 2', read: 100 }, { id: 'archive' }, { next: 'page 3' }, null],
        found: [found, { ...found, live: 'yes' }, { ...found, id: '' }, { id: 'm2' }, 'x'],
        told: true,
      })
    ).toEqual({ done: ['inbox'], at: [{ id: 'sent', next: 'page 2', read: 100 }, { id: 'archive' }], found: [found, { ...found, live: false }], told: true });
  });

  it('starts again when its lists are not lists', () => {
    expect(searchIn({ done: 'inbox', at: { id: 'sent' }, found: 1, told: 'yes' })).toEqual({ done: [], at: [], found: [] });
  });
});
