import { err } from '../domain/result.ts';
import type { Files, FilesError } from './ports/files.ts';
import { STATE_FILE_NAME } from './state-file.ts';

// What the disk refused when a run looked for damaged records at its start: a record, or a folder of sources whose names it
// did not give. Such a record stays refused until the run ends, also when the disk gives it a moment later. A sync that read
// a damaged one then would start from nothing and write each note again, with no copy of it and of what a person wrote.
export type RunRefusals = {
  readonly over: (files: Files) => Files;
  // A new run asks the disk again.
  readonly start: () => void;
  readonly refuse: (path: string, error: FilesError) => void;
};

export const createRunRefusals = (): RunRefusals => {
  const refused = new Map<string, FilesError>();
  const isBelow = (path: string, folder: string): boolean => path.startsWith(`${folder}/`) && path.endsWith(`/${STATE_FILE_NAME}`);
  return {
    over: (files) => ({
      ...files,
      readText: async (path) => {
        const held = [...refused].find(([one]) => one === path || isBelow(path, one));
        return held === undefined ? files.readText(path) : err(held[1]);
      },
    }),
    start: () => refused.clear(),
    refuse: (path, error) => {
      refused.set(path, error);
    },
  };
};
