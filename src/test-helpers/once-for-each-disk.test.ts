import { describe, expect, it } from 'bun:test';
import { createFilesFake } from './files-fake.ts';
import type { FilesFake } from './files-fake.ts';
import { onceForEachDisk } from './once-for-each-disk.ts';

const diskOf = (texts: Readonly<Record<string, string>>, bytes: ReadonlyArray<number> = []): FilesFake => {
  const disk = createFilesFake({ texts });
  if (bytes.length > 0) disk.binary.set('kb/a.png', new Uint8Array(bytes));
  return disk;
};

describe('the rest of a story', () => {
  it('is played one time for the same disk, and again for one with another text, path, order or byte', async () => {
    let played = 0;
    const rest = onceForEachDisk(async (disk) => {
      played += 1;
      // A run writes on its disk, which is no longer the one it was given.
      disk.written.set('kb/new.md', 'x');
      return played;
    });
    const disks = [
      () => diskOf({ 'kb/a.md': 'a', 'kb/b.md': 'b' }),
      () => diskOf({ 'kb/a.md': 'a', 'kb/b.md': 'c' }),
      () => diskOf({ 'kb/a.md': 'a', 'kb/c.md': 'b' }),
      () => diskOf({ 'kb/b.md': 'b', 'kb/a.md': 'a' }),
      () => diskOf({ 'kb/a.md': 'a', 'kb/b.md': 'b' }, [1]),
      () => diskOf({ 'kb/a.md': 'a', 'kb/b.md': 'b' }, [2]),
    ];
    const answers: number[] = [];
    for (const disk of [...disks, ...disks]) answers.push(await rest(disk()));

    expect(answers).toEqual([1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 6]);
  });

  it('fails for each of the same disks when it fails', async () => {
    const rest = onceForEachDisk(async () => {
      throw new Error('lost');
    });

    await expect(rest(diskOf({}))).rejects.toThrow('lost');
    await expect(rest(diskOf({}))).rejects.toThrow('lost');
  });
});
