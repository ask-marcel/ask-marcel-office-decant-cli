import type { Files } from '../use-cases/ports/files.ts';
import type { FilesFake } from './files-fake.ts';

// A disk that does not give one file, as when another program holds it open, for its first reads or for good.
export const refusingReads = (files: FilesFake, refused: string, most = Infinity): FilesFake => {
  let reads = 0;
  const readText: Files['readText'] = async (path) => {
    if (path === refused) reads += 1;
    return path === refused && reads <= most ? { ok: false, error: { kind: 'read-failed', path, message: 'held open' } } : files.readText(path);
  };
  return { ...files, readText };
};
