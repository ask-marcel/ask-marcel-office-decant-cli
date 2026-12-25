import type { ProblemSource } from '../domain/problem-row.ts';
import type { StepError } from './ports/step-error.ts';
import type { SourceRun } from './sync-site.ts';

// A source that stopped part way, as a run in the report. Its counts are those of what it named: how much it
// wrote is not known here. Its id is none of a source that ran, so the report still says that the
// source was not checked to its end.
const savedRun = ({ kind, source, notes }: ProblemSource): SourceRun => {
  const gaveUp = notes.gaveUp ?? [];
  const summary = { converted: 0, moved: 0, archived: notes.archived.length, skipped: notes.skipped.length, failed: notes.failed.length + gaveUp.length, queued: 0 };
  // Some sources have their new ones in `givenUp` already.
  const added = gaveUp.filter((entry) => !notes.givenUp.some(({ path, reason }) => path === entry.path && reason === entry.reason));
  return { id: `stopped:${source}`, kind, source, summary, notes: { ...notes, givenUp: [...notes.givenUp, ...added] } };
};

// The run of a source that failed, with what it saved before that in front of the failure.
export const withSaved = (run: SourceRun, saved: ProblemSource | undefined): SourceRun => {
  if (saved === undefined) return run;
  const { summary, notes } = savedRun(saved);
  // The name it was recorded under: one that was renamed since is held under its old name.
  return {
    ...run,
    source: saved.source,
    summary: { ...summary, skipped: summary.skipped + run.summary.skipped, failed: summary.failed + run.summary.failed },
    notes: { ...run.notes, ...notes, skipped: [...notes.skipped, ...run.notes.skipped], failed: [...notes.failed, ...run.notes.failed] },
  };
};

// The run of a source for the error of a run that stops after it: only one with something to name, since its end is not
// written down.
export const namingRun = (run: SourceRun | undefined): ReadonlyArray<SourceRun> => {
  if (run === undefined) return [];
  const { skipped, failed, givenUp, gaveUp = [], archived } = run.notes;
  return [skipped, failed, givenUp, gaveUp, archived].some((list) => list.length > 0) ? [run] : [];
};

// What the report names of a run: the sources that ran, and what the last one saved before it stopped.
export const reportedOf = (
  outcome: { readonly ok: true; readonly value: ReadonlyArray<SourceRun> } | { readonly ok: false; readonly error: StepError & { readonly ran?: ReadonlyArray<SourceRun> } }
): ReadonlyArray<SourceRun> => {
  if (outcome.ok) return outcome.value;
  const { ran = [], saved } = outcome.error;
  return saved === undefined ? ran : [...ran, savedRun(saved)];
};
