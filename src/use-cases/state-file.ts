import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { Files, FilesError } from './ports/files.ts';
import type { StepError } from './ports/step-error.ts';

export const STATE_FILE_NAME = '.sync-state.json';

type Fault = { readonly kind: string; readonly message: string };

// Said to a person who never opened the file: what happened, the likely reason, and what comes next.
export const refusedState = (error: FilesError): StepError => ({
  step: 'readState',
  cause: error.kind,
  message: `${error.path} cannot be read (${error.message}). Another program can have it open, or you have no right to read it. The record of this source was not changed, and the next run tries again.`,
});

// A folder of the copy that the disk refuses: what is in it is not known, which is not the same as nothing.
export const refusedFolder = (error: FilesError): StepError => ({
  step: 'listFolder',
  cause: error.kind,
  message: `${error.path} cannot be read (${error.message}). You can have no right to read it, or its disk is not there. Nothing in it was changed, and the next run tries again.`,
});

// What a source recorded before. Nothing when it has no state yet. A state that is there and that the disk refuses stops
// the source: taken for none, it would be written over. `unusable` is told of a text that is no state of this version.
export const readState = async <S>(
  files: Pick<Files, 'readText'>,
  path: string,
  parse: (raw: unknown) => Result<S, Fault>,
  unusable: (fault: Fault) => void
): Promise<Result<S | undefined, StepError>> => {
  const text = await files.readText(path);
  if (!text.ok) return text.error.kind === 'not-found' ? ok(undefined) : err(refusedState(text.error));
  const raw = parseJson(text.value);
  const state = raw.ok ? parse(raw.value) : raw;
  if (state.ok) return state;
  unusable(state.error);
  return ok(undefined);
};
