import type { Result } from '../domain/result.ts';
import type { SourceKind } from '../domain/sync-state.ts';
import type { PickerView } from './ports/picker-view.ts';
import type { Prompt } from './ports/prompt.ts';
import type { StepError } from './ports/step-error.ts';
import type { SourceRun } from './sync-site.ts';

export type SourceSecondsDeps = {
  // Milliseconds from any fixed moment. A clock that never goes back, so a change of the time of the
  // machine during a run cannot give a source fewer seconds than none.
  readonly now: () => number;
  readonly prompt: Pick<Prompt, 'show'>;
  readonly view: Pick<PickerView, 'sourceSeconds'>;
};

type SyncSource<I> = (input: I) => Promise<Result<SourceRun, StepError>>;

export type SourceSeconds = {
  // The same sync, with its time kept until the run shows it.
  readonly timed: <I>(kind: SourceKind, sync: SyncSource<I>) => SyncSource<I>;
  // One line for each source since the last time, in the order they ran.
  readonly show: () => void;
};

const MS = 1_000;

// Where the minutes of a run go. A run gave one total, so nobody could tell which source to read less
// often. The listing of the sources, before the first of them runs, is in no line.
export const createSourceSeconds = (deps: SourceSecondsDeps): SourceSeconds => {
  let lines: ReadonlyArray<string> = [];
  return {
    timed: (kind, sync) => async (input) => {
      const from = deps.now();
      const ran = await sync(input);
      lines = [...lines, deps.view.sourceSeconds((deps.now() - from) / MS, kind, ran.ok ? ran.value.source : undefined)];
      return ran;
    },
    show: () => {
      for (const line of lines) deps.prompt.show(line);
      lines = [];
    },
  };
};
