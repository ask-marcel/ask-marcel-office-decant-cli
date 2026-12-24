import type { ProblemSource } from '../../domain/problem-row.ts';
import type { Result } from '../../domain/result.ts';
import type { StepError } from './step-error.ts';

// Puts the rows of what a source could not get in the problem file of the run, on disk, before the
// source saves the state that stops the next run from naming it again. Refused, the source stops there.
// `landed` is called as soon as they are on disk: a source that had to stop meanwhile hears nothing back.
export type RecordProblems = (source: ProblemSource, landed?: () => void) => Promise<Result<void, StepError>>;
