import type { Result } from '../domain/result.ts';
import { REFUSED_PATHS } from '../use-cases/get-local.ts';
import type { StepError } from '../use-cases/ports/step-error.ts';
import type { SourceRun } from '../use-cases/sync-site.ts';

// What a script that runs ask-marcel-office-sync reads back. A backup, or a commit of the knowledge base, goes on
// after a run that finished, with failed items or without, and stops after one that did not.
export const EXIT_DONE = 0;
export const EXIT_STOPPED = 1;
export const EXIT_BAD_OPTIONS = 2;
export const EXIT_DONE_WITH_FAILURES = 3;
// Another ask-marcel-office-sync process holds the knowledge base: nothing was read or written, so try again later.
export const EXIT_LOCKED = 4;

// A prune that stopped stopped the run; one whose files would not all delete finished with failures.
export const pruneExitCode = (outcome: Result<ReadonlyArray<{ readonly stuck: number }>, unknown>): number => {
  if (!outcome.ok) return EXIT_STOPPED;
  return outcome.value.some((source) => source.stuck > 0) ? EXIT_DONE_WITH_FAILURES : EXIT_DONE;
};

export const exitCodeOf = (outcome: Result<ReadonlyArray<SourceRun>, unknown>): number => {
  if (!outcome.ok) return EXIT_STOPPED;
  return outcome.value.some((source) => source.summary.failed > 0) ? EXIT_DONE_WITH_FAILURES : EXIT_DONE;
};

// A get of a path that ask-marcel-office-sync can refuse before any work (inside the export folder, or a folder)
// ends as a mistyped option does. Each other failed get stopped.
export const exitCodeOfGet = (got: Result<unknown, StepError>): number => {
  if (got.ok) return EXIT_DONE;
  return REFUSED_PATHS.has(got.error.cause) ? EXIT_BAD_OPTIONS : EXIT_STOPPED;
};
