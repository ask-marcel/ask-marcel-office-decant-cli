import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { moveToNew } from './move-new.ts';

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
