import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Disk } from './disk.ts';
import { createDisk } from './disk.ts';

const root = mkdtempSync(join(tmpdir(), 'contoso-disk-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const CHANGES: ReadonlyArray<readonly [string, (disk: Disk, kb: string) => Promise<unknown>]> = [
  ['a text', async ({ files }, kb) => files.writeText(`${kb}/note.md`, 'new')],
  ['bytes', async ({ files }, kb) => files.writeBytes(`${kb}/note.md`, new Uint8Array([1]))],
  ['a move', async ({ files }, kb) => files.move(`${kb}/note.md`, `${kb}/moved.md`)],
  ['a line at the end', async ({ appendText }, kb) => appendText(`${kb}/note.md`, 'more')],
  ['a delete', async ({ removeFile }, kb) => removeFile(`${kb}/note.md`)],
  ['a delete of a folder', async ({ removeFolder }, kb) => removeFolder(`${kb}`)],
];

const kbIn = (): string => {
  const kb = mkdtempSync(join(root, 'kb-'));
  mkdirSync(kb, { recursive: true });
  writeFileSync(join(kb, 'note.md'), 'old');
  return kb;
};
const noteIn = (kb: string): string | undefined => (existsSync(join(kb, 'note.md')) ? readFileSync(join(kb, 'note.md'), 'utf8') : undefined);

describe('a change on the disk', () => {
  it.each(CHANGES)('%s waits for the look at the lock', async (_, change) => {
    const kb = kbIn();
    const seen: Array<string | undefined> = [];
    const look = async (): Promise<void> => {
      seen.push(noteIn(kb));
    };
    await change(createDisk(look, kb), kb);

    expect(seen).toEqual(['old']);
    expect(noteIn(kb)).not.toBe('old');
  });
});
