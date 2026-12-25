import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Result } from '../domain/result.ts';
import type { FilesError } from '../use-cases/ports/files.ts';
import { createBunFiles } from './files-bun.ts';
import type { Renaming } from './files-bun.ts';

const root = mkdtempSync(join(tmpdir(), 'contoso-refused-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const kindOf = (answer: Result<unknown, FilesError>): string => (answer.ok ? 'ok' : answer.error.kind);

// A link to itself is there, and the system refuses each look behind it, for every user. A file without rights does
// the same, but not for the user that runs the tests in a container.
const refusedIn = (folder: string): string => {
  mkdirSync(join(root, folder));
  const path = join(root, folder, 'loop');
  symlinkSync('loop', path);
  return path;
};

const failing = (code: string): Promise<void> => Promise.reject(Object.assign(new Error('refused'), { code }));

describe('a file that the disk refuses', () => {
  it('is refused and not missing, read as text, as bytes, looked for, or listed as a folder', async () => {
    const files = createBunFiles();
    const path = refusedIn('read');

    for (const answer of [await files.readText(path), await files.readBytes(path), await files.exists(path), await files.listDirectoryNames(path)]) {
      expect(kindOf(answer)).toBe('read-failed');
      expect(answer.ok || answer.error.message).toContain('ELOOP');
    }
  });

  it('is missing when nothing has its name, or when its folder is a file', async () => {
    const files = createBunFiles();
    writeFileSync(join(root, 'note.md'), 'a note');

    for (const path of [join(root, 'none.json'), join(root, 'none', 'state.json'), join(root, 'note.md', 'state.json')]) {
      expect(kindOf(await files.readText(path))).toBe('not-found');
      expect(kindOf(await files.readBytes(path))).toBe('not-found');
      expect(kindOf(await files.listDirectoryNames(path))).toBe('not-found');
      expect(await files.exists(path)).toEqual({ ok: true, value: false });
    }
    expect(await files.exists(join(root, 'note.md'))).toEqual({ ok: true, value: true });
    expect(await files.exists(root)).toEqual({ ok: true, value: false });
  });

  it('keeps its place when another file would move there', async () => {
    const path = refusedIn('move');
    writeFileSync(join(root, 'mine.md'), 'mine');

    expect(kindOf(await createBunFiles().move(join(root, 'mine.md'), path))).toBe('write-failed');
    expect(readFileSync(join(root, 'mine.md'), 'utf8')).toBe('mine');
  });
});

describe('the content of a file that is written', () => {
  const flushing = (flush: Renaming['flush']): Renaming => ({ rename, sleep: async () => undefined, flush });

  it('is on the disk before its name takes the place of the old one', async () => {
    const path = join(root, 'state.json');
    writeFileSync(path, 'old');
    const seen: string[] = [];
    const files = createBunFiles(
      'linux',
      flushing(async (beside) => {
        seen.push(readFileSync(beside, 'utf8'), readFileSync(path, 'utf8'));
      })
    );

    expect(kindOf(await files.writeText(path, 'new'))).toBe('ok');
    expect(seen).toEqual(['new', 'old']);
    expect(readFileSync(path, 'utf8')).toBe('new');
  });

  it('that does not reach the disk fails the write, and the old one stays with nothing beside it', async () => {
    for (const code of ['EIO', 'ENOSPC', 'EDQUOT']) {
      const folder = join(root, code);
      mkdirSync(folder);
      writeFileSync(join(folder, 'state.json'), 'old');

      expect(
        kindOf(
          await createBunFiles(
            'linux',
            flushing(async () => failing(code))
          ).writeText(join(folder, 'state.json'), 'new')
        )
      ).toBe('write-failed');
      expect(readFileSync(join(folder, 'state.json'), 'utf8')).toBe('old');
      expect(readdirSync(folder)).toEqual(['state.json']);
    }
  });

  it('lands all the same on a disk that knows no flush, or while a scanner holds the new file', async () => {
    for (const code of ['EINVAL', 'EBUSY']) {
      const path = join(root, `${code}.json`);
      expect(
        kindOf(
          await createBunFiles(
            'linux',
            flushing(async () => failing(code))
          ).writeText(path, 'new')
        )
      ).toBe('ok');
      expect(readFileSync(path, 'utf8')).toBe('new');
    }
  });
});
