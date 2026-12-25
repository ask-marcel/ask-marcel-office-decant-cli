import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { Files } from './ports/files.ts';
import type { StepError } from './ports/step-error.ts';

// The sources whose record was lost and that are not read whole again yet, by their folder in the copy. Kept on the disk,
// since that can take several runs, and until then each note can hold words of a person that no record tells of.
export const REREAD_FILE = '.reread-sources.json';

// `id` is unknown while nothing says which source the folder is of.
export type Reread = { readonly folder: string; readonly id?: string };

export type RereadStore = {
  readonly load: () => Promise<Result<ReadonlyArray<Reread>, StepError>>;
  readonly save: (all: ReadonlyArray<Reread>) => Promise<Result<void, StepError>>;
};

const isReread = (raw: unknown): raw is Reread => typeof raw === 'object' && raw !== null && 'folder' in raw && typeof raw.folder === 'string';

// One folder one time, with the last id that is known of it.
export const withReread = (all: ReadonlyArray<Reread>, one: Reread): ReadonlyArray<Reread> => [
  ...all.filter(({ folder }) => folder !== one.folder),
  { ...all.find(({ folder }) => folder === one.folder), ...one },
];

export const createRereadStore = (files: Pick<Files, 'readText' | 'writeText'>, kbRoot: string): RereadStore => {
  const path = `${kbRoot}/${REREAD_FILE}`;
  return {
    load: async () => {
      const text = await files.readText(path);
      if (!text.ok)
        return text.error.kind === 'not-found'
          ? ok([])
          : err({ step: 'loadReread', cause: text.error.kind, message: `${path} cannot be read (${text.error.message}). Close each program that uses this file, then run again.` });
      const raw = parseJson(text.value);
      return ok(raw.ok && Array.isArray(raw.value) ? raw.value.filter(isReread) : []);
    },
    save: async (all) => {
      const written = await files.writeText(path, `${JSON.stringify(all, undefined, 2)}\n`);
      return written.ok ? ok(undefined) : err({ step: 'saveReread', cause: written.error.kind, message: `${path} will not write: ${written.error.message}` });
    },
  };
};
