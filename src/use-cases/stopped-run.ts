import type { ProblemSource } from '../domain/problem-row.ts';
import type { ReportEntry } from '../domain/report.ts';
import type { StepError } from './ports/step-error.ts';
import type { BesideItems } from './record-rows.ts';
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

const NOTHING: ProblemSource['notes'] = { skipped: [], failed: [], givenUp: [], archived: [] };

// What adds the notes of the other work behind those of a source. None when that work has nothing to name.
const notesBeside = (beside: ReadonlyArray<BesideItems>): ((notes: ProblemSource['notes']) => ProblemSource['notes']) | undefined => {
  const more = (list: 'skipped' | 'failed' | 'givenUp'): ReadonlyArray<ReportEntry> => beside.flatMap(({ notes }) => notes?.[list] ?? []);
  const [skipped, failed, givenUp] = [more('skipped'), more('failed'), more('givenUp')];
  const putAside = beside.map((one) => one.putAside?.()).find((line) => line !== undefined);
  if (putAside === undefined && skipped.length + failed.length + givenUp.length === 0) return undefined;
  return (notes) => ({
    ...notes,
    skipped: [...notes.skipped, ...skipped],
    failed: [...notes.failed, ...failed],
    givenUp: [...notes.givenUp, ...givenUp],
    ...(putAside === undefined ? {} : { putAside }),
  });
};

// What the error of a source that stopped takes with it: what the source recorded, with the notes of its other work
// behind it, and how many older files it made whole.
export const stoppedWith = async (
  saved: ProblemSource | undefined,
  own: Pick<ProblemSource, 'kind' | 'source'> | undefined,
  beside: ReadonlyArray<BesideItems>
): Promise<Pick<StepError, 'saved' | 'mended'>> => {
  let count = 0;
  for (const { mended: counted } of beside) count += counted === undefined ? 0 : await counted();
  const mended = count === 0 ? {} : { mended: count };
  const more = notesBeside(beside);
  const from = saved ?? (more === undefined || own === undefined ? undefined : { ...own, notes: NOTHING });
  if (from === undefined) return mended;
  return { ...mended, saved: more === undefined ? from : { ...from, notes: more(from.notes) } };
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
  const { skipped, failed, givenUp, gaveUp = [], archived, putAside } = run.notes;
  return putAside !== undefined || [skipped, failed, givenUp, gaveUp, archived].some((list) => list.length > 0) ? [run] : [];
};

// What the report names of a run: the sources that ran, and what the last one saved before it stopped.
export const reportedOf = (
  outcome: { readonly ok: true; readonly value: ReadonlyArray<SourceRun> } | { readonly ok: false; readonly error: StepError & { readonly ran?: ReadonlyArray<SourceRun> } }
): ReadonlyArray<SourceRun> => {
  if (outcome.ok) return outcome.value;
  const { ran = [], saved } = outcome.error;
  return saved === undefined ? ran : [...ran, savedRun(saved)];
};
