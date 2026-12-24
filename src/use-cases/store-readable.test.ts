import { describe, expect, it } from 'bun:test';
import type { Result } from '../domain/result.ts';
import { err } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { isStoreReadable } from './list-synced-sources.ts';
import type { Files, FilesError } from './ports/files.ts';

const FOLDERS = { kb: ['Mailbox', 'Teams'], 'kb/Teams': ['Contoso', 'Notes'] };
const TEXTS = { 'kb/Mailbox/.sync-state.json': '{}', 'kb/Teams/Contoso/.sync-state.json': '{}' };

// The store with one path that the disk refuses.
const refusing = (method: 'readText' | 'listDirectoryNames', refused: string): Files => {
  const files = createFilesFake({ directories: FOLDERS, texts: TEXTS });
  const refusal = (path: string): Result<never, FilesError> => err({ kind: 'read-failed', path, message: 'no access' });
  return method === 'readText'
    ? { ...files, readText: async (path) => (path === refused ? refusal(path) : files.readText(path)) }
    : { ...files, listDirectoryNames: async (path) => (path === refused ? refusal(path) : files.listDirectoryNames(path)) };
};

describe('if the knowledge base can be read', () => {
  it('is so for one with folders that hold no source, and for an empty one', async () => {
    expect(await isStoreReadable({ files: createFilesFake({ directories: FOLDERS, texts: TEXTS }), kbRoot: 'kb' })).toBe(true);
    expect(await isStoreReadable({ files: createFilesFake({ directories: { kb: [] } }), kbRoot: 'kb' })).toBe(true);
    // A folder that went away after the list of the folders.
    expect(await isStoreReadable({ files: createFilesFake({ directories: { kb: ['Teams'] } }), kbRoot: 'kb' })).toBe(true);
  });

  it.each([
    ['listDirectoryNames' as const, 'kb'],
    ['listDirectoryNames' as const, 'kb/Teams'],
    ['readText' as const, 'kb/Mailbox/.sync-state.json'],
    ['readText' as const, 'kb/Teams/Contoso/.sync-state.json'],
  ])('is not so when %s of %s is refused', async (method, path) => {
    expect(await isStoreReadable({ files: refusing(method, path), kbRoot: 'kb' })).toBe(false);
  });
});
