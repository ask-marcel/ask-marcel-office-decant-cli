import type { Change } from '../domain/change-row.ts';
import type { RunningProblems } from '../domain/problem-row.ts';
import type { ReportNotes } from '../domain/report.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { RecordProblems } from './ports/record-problems.ts';
import type { StepError } from './ports/step-error.ts';

// The two files of a run that a source writes in before it saves its state. Absent, the run has none.
// `beforeStop` takes what a source did beside its items, for the report of one that stops: one that ends says it itself.
export type RunFiles = { readonly recordChanges?: RecordChanges; readonly recordProblems?: RecordProblems; readonly beforeStop?: (done: BesideItems) => void };

// `mended` counts, at the stop, the files of an older version that are whole by then, which is told one time. `notes` are
// of the files that a pass before the sync left or could not write. `putAside` is the line on the old notes that were
// copied by then for the words of a person.
export type BesideItems = {
  readonly mended?: () => Promise<number>;
  readonly putAside?: () => string | undefined;
  readonly notes?: Partial<Pick<ReportNotes, 'skipped' | 'failed' | 'givenUp'>>;
};

// The rows that wait for a state save, handed over in one call before it. No rows, or no change file
// for this run, is nothing to hand over.
export const recordRows = async (record: RecordChanges | undefined, rows: ReadonlyArray<Change>): Promise<Result<void, StepError>> =>
  rows.length === 0 || record === undefined ? ok(undefined) : record(rows);

// All that a state save must find on disk: the rows of what changed, and of what could not be got. An
// item saved as done is never named again, so one saved before its rows would be lost to a run that
// stops after it.
export const recordAll = async (files: RunFiles, rows: ReadonlyArray<Change>, source: RunningProblems): Promise<Result<void, StepError>> => {
  const recorded = await recordRows(files.recordChanges, rows);
  if (!recorded.ok || files.recordProblems === undefined) return recorded;
  return files.recordProblems(source);
};
