import type { Files } from '../use-cases/ports/files.ts';
import type { FilesFake } from './files-fake.ts';

// What the stories of a person who writes in the notes of a copy have in common, and what can go wrong in one run.

const isNote = (path: string): boolean => path.endsWith('.md') && !path.includes('/_archive/') && !(path.split('/').at(-1) ?? '').startsWith('_');

// Another word in each note, so that the loss of one shows.
export const writeIn = (files: FilesFake, word: string): ReadonlyArray<string> =>
  [...files.written.keys()].filter(isNote).map((path, at) => {
    const own = `${word} ${at}.`;
    files.written.set(path, `${files.written.get(path) ?? ''}\n${own}\n`);
    return own;
  });

export const lostOf = (files: FilesFake, words: ReadonlyArray<string>): ReadonlyArray<string> => {
  const all = [...files.written.values()].join('\n');
  return words.filter((word) => !all.includes(word));
};

export type Fault = { readonly name: string; readonly on: (files: FilesFake, at: number) => { readonly files: Files; readonly count: () => number } };

const refusal = (
  kind: 'read-failed' | 'write-failed',
  path: string
): { readonly ok: false; readonly error: { readonly kind: typeof kind; readonly path: string; readonly message: string } } => ({
  ok: false,
  error: { kind, path, message: 'the disk refuses' },
});

// One call of the run is refused, or it is the last one before the run is killed.
export const FAULTS: ReadonlyArray<Fault> = [
  {
    name: 'one read of a note is refused',
    on: (files, at) => {
      let reads = 0;
      const readText: Files['readText'] = async (path) => {
        if (path.endsWith('.md')) reads += 1;
        return path.endsWith('.md') && reads === at ? refusal('read-failed', path) : files.readText(path);
      };
      return { files: { ...files, readText }, count: () => reads };
    },
  },
  {
    name: 'one note is not given for the whole run',
    on: (files, at) => {
      const notes = [...files.written.keys()].filter((path) => path.endsWith('.md') && !path.includes('/_archive/'));
      const readText: Files['readText'] = async (path) => (path === notes[at - 1] ? refusal('read-failed', path) : files.readText(path));
      return { files: { ...files, readText }, count: () => notes.length };
    },
  },
  {
    name: 'one write is refused',
    on: (files, at) => {
      let writes = 0;
      const writeText: Files['writeText'] = async (path, text) => {
        writes += 1;
        return writes === at ? refusal('write-failed', path) : files.writeText(path, text);
      };
      return { files: { ...files, writeText }, count: () => writes };
    },
  },
  {
    name: 'the run is killed after one of its writes',
    on: (files, at) => {
      let writes = 0;
      const dead = (): void => {
        if (writes >= at) throw new Error('killed');
      };
      const writeText: Files['writeText'] = async (path, text) => {
        dead();
        writes += 1;
        return files.writeText(path, text);
      };
      const readText: Files['readText'] = async (path) => {
        dead();
        return files.readText(path);
      };
      return { files: { ...files, readText, writeText }, count: () => writes };
    },
  },
];

export const copyOf = (files: FilesFake, from: FilesFake): void => {
  files.written.clear();
  for (const [path, text] of from.written) files.written.set(path, text);
};
