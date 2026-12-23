import { CHOSEN_FILE, NOTHING_CHOSEN, parseChosen, serializeChosen } from '../domain/chosen-sources.ts';
import type { Chosen } from '../domain/chosen-sources.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { Files } from './ports/files.ts';
import type { StepError } from './ports/step-error.ts';

export type ChosenStore = {
  readonly load: () => Promise<Result<Chosen, StepError>>;
  readonly save: (chosen: Chosen) => Promise<Result<void, StepError>>;
};

// Read and written only by a run that holds the lock of the store, so no run writes over the entries of
// another. A file that cannot be read stops the run: going on without it would lose what it names.
export const createChosenStore = (files: Files, kbRoot: string): ChosenStore => {
  const path = `${kbRoot}/${CHOSEN_FILE}`;
  return {
    load: async () => {
      const text = await files.readText(path);
      if (!text.ok)
        return text.error.kind === 'not-found' ? ok(NOTHING_CHOSEN) : err({ step: 'loadChosen', cause: text.error.kind, message: `${path} will not read: ${text.error.message}` });
      const parsed = parseChosen(text.value);
      return parsed.ok ? parsed : err({ step: 'loadChosen', cause: parsed.error.kind, message: `${path} will not read: ${parsed.error.message}` });
    },
    save: async (chosen) => {
      const written = await files.writeText(path, serializeChosen(chosen));
      return written.ok ? ok(undefined) : err({ step: 'saveChosen', cause: written.error.kind, message: `${path} will not write: ${written.error.message}` });
    },
  };
};
