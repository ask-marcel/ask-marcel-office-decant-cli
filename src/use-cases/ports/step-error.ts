import type { ProblemSource } from '../../domain/problem-row.ts';

export type StepError = {
  readonly step: string;
  readonly cause: string;
  readonly message: string;
  // The HTTP status of a refusal by Microsoft, when it gave one.
  readonly status?: number;
  // What a source could not get of the items it saved before it stopped, for the report of the run.
  readonly saved?: ProblemSource;
  // How many files of an older version the source made whole before it stopped.
  readonly mended?: number;
};
