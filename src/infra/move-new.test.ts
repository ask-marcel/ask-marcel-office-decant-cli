import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMoveToNew, moveToNew } from './move-new.ts';

const root = mkdtempSync(join(tmpdir(), 'move-new-'));
const folderAt = (): string => mkdtempSync(join(root, 'one-'));

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('a move to a name that must be new', () => {
  it('takes the file to the new name', async () => {
    const folder = folderAt();
    writeFileSync(join(folder, 'a'), 'text');

    expect(await moveToNew(join(folder, 'a'), join(folder, 'b'))).toEqual({ ok: true, value: undefined });
    expect([readdirSync(folder), readFileSync(join(folder, 'b'), 'utf8')]).toEqual([['b'], 'text']);
  });

  it('is refused by a file at the new name, and both files stay', async () => {
    const folder = folderAt();
    writeFileSync(join(folder, 'late'), 'late');
    writeFileSync(join(folder, 'b'), 'text');

    expect(await moveToNew(join(folder, 'late'), join(folder, 'b'))).toMatchObject({ ok: false, error: { kind: 'write-failed', path: join(folder, 'b') } });
    expect([readFileSync(join(folder, 'late'), 'utf8'), readFileSync(join(folder, 'b'), 'utf8')]).toEqual(['late', 'text']);
  });

  it('is refused when nothing is at the old name', async () => {
    expect(await moveToNew(join(folderAt(), 'none'), join(root, 'c'))).toMatchObject({ ok: false, error: { kind: 'write-failed' } });
  });

  it('of many at the same moment, one succeeds and the file at the new name is whole', async () => {
    const folder = folderAt();
    writeFileSync(join(folder, 'one'), 'one text');

    const moves = await Promise.all(Array.from({ length: 20 }, async () => moveToNew(join(folder, 'one'), join(folder, 'two'))));

    expect(moves.filter((move) => move.ok)).toHaveLength(1);
    expect(readFileSync(join(folder, 'two'), 'utf8')).toBe('one text');
  });
});

// A full disk, or a kill, in the middle of the copy: half of the text is on the disk then.
describe('a move that is cut off in its copy', () => {
  it('leaves nothing at the new name and nothing beside it, and the file at the old name stays whole', async () => {
    const folder = folderAt();
    writeFileSync(join(folder, 'old'), 'settings');
    const fullDisk = createMoveToNew({
      link,
      copy: async (_, to) => {
        writeFileSync(to, 'sett');
        throw new Error('ENOSPC: no space left on device');
      },
    });

    expect(await fullDisk(join(folder, 'old'), join(folder, 'new'))).toMatchObject({
      ok: false,
      error: { kind: 'write-failed', path: join(folder, 'new'), message: 'ENOSPC: no space left on device' },
    });
    expect([readdirSync(folder), readFileSync(join(folder, 'old'), 'utf8')]).toEqual([['old'], 'settings']);
  });

  it('has no file at the new name before the copy is whole, so a kill leaves none', async () => {
    const folder = folderAt();
    writeFileSync(join(folder, 'old'), 'settings');
    const seen: boolean[] = [];
    const watched = createMoveToNew({
      link,
      copy: async (from, to) => {
        await copyFile(from, to);
        seen.push(existsSync(join(folder, 'new')));
      },
    });

    expect((await watched(join(folder, 'old'), join(folder, 'new'))).ok).toBe(true);
    expect([seen, readdirSync(folder)]).toEqual([[false], ['new']]);
  });
});

describe('a move on a disk with no hard links', () => {
  const noLinks = createMoveToNew({ copy: copyFile, link: async () => Promise.reject(new Error('EPERM: operation not permitted, link')) });

  it('takes the file to the new name, with nothing beside it', async () => {
    const folder = folderAt();
    writeFileSync(join(folder, 'old'), 'settings');

    expect((await noLinks(join(folder, 'old'), join(folder, 'new'))).ok).toBe(true);
    expect([readdirSync(folder), readFileSync(join(folder, 'new'), 'utf8')]).toEqual([['new'], 'settings']);
  });

  it('is refused by a file at the new name', async () => {
    const folder = folderAt();
    writeFileSync(join(folder, 'old'), 'settings');
    writeFileSync(join(folder, 'new'), 'first');

    expect((await noLinks(join(folder, 'old'), join(folder, 'new'))).ok).toBe(false);
    expect([readdirSync(folder).length, readFileSync(join(folder, 'new'), 'utf8')]).toEqual([2, 'first']);
  });
});
