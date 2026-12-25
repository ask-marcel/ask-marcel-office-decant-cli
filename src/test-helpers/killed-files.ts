import type { Files } from '../use-cases/ports/files.ts';
import { createFilesFake } from './files-fake.ts';
import type { FilesFake, FilesFakeSeed } from './files-fake.ts';

export type KilledFiles = { readonly files: Files; readonly writes: () => number };

// The disk of a run that is killed right after so many writes: from there on it answers nothing more.
export const killedAfter = (disk: Files, most: number): KilledFiles => {
  let writes = 0;
  const whileAlive = async <T>(work: () => Promise<T>): Promise<T> => {
    if (writes >= most) throw new Error('killed');
    return work();
  };
  const counted = async <T>(work: () => Promise<T>): Promise<T> =>
    whileAlive(async () => {
      writes += 1;
      return work();
    });
  return {
    writes: () => writes,
    files: {
      readText: async (path) => whileAlive(async () => disk.readText(path)),
      readBytes: async (path) => whileAlive(async () => disk.readBytes(path)),
      listDirectoryNames: async (path) => whileAlive(async () => disk.listDirectoryNames(path)),
      exists: async (path) => whileAlive(async () => disk.exists(path)),
      writeText: async (path, text) => counted(async () => disk.writeText(path, text)),
      writeBytes: async (path, bytes) => counted(async () => disk.writeBytes(path, bytes)),
      move: async (from, to) => counted(async () => disk.move(from, to)),
    },
  };
};

// The same copy on another disk, so that each kill starts from the same one.
export const copyOf = (disk: FilesFake, seed: FilesFakeSeed = {}): FilesFake => {
  const files = createFilesFake({ ...seed, texts: Object.fromEntries(disk.written) });
  for (const [path, bytes] of disk.binary) files.binary.set(path, bytes);
  return files;
};
