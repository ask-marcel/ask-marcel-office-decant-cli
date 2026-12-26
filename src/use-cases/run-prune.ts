import { DEFAULT_KEEP_RUNS_DAYS } from '../domain/change-row.ts';
import type { Result } from '../domain/result.ts';
import type { RetryAside } from './aside-ledger.ts';
import type { OpenChangeLog } from './change-log.ts';
import type { Clock } from './ports/clock.ts';
import type { Prompt } from './ports/prompt.ts';
import type { PruneView } from './ports/prune-view.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import type { Prune, PruneInput } from './prune.ts';
import type { SourcePruned } from './prune-steps.ts';

// A prune as a run asks for it: the number, what to keep, and a dry run; the rows go where the run says.
export type PruneRequest = Omit<PruneInput, 'recordChanges'>;

export type PruneOutcome = Result<ReadonlyArray<SourcePruned>, StepError>;

export type ShowPrune = { readonly prompt: Prompt; readonly view: PruneView };

// What a prune did, on stdout: the lines of a dry run, a line for each source and the total.
export const showPruned = (deps: ShowPrune, outcome: PruneOutcome, dryRun: boolean): void => {
  if (!outcome.ok) return;
  for (const source of outcome.value) {
    if (dryRun) for (const line of source.lines) deps.prompt.show(deps.view.line(line));
    deps.prompt.show(deps.view.source(source, dryRun));
  }
  deps.prompt.show(deps.view.total(outcome.value, dryRun));
  if (deps.view.ownWords !== undefined && outcome.value.some(({ pruned }) => pruned > 0)) deps.prompt.show(deps.view.ownWords(dryRun));
};

// Prunes after a sync, into the change file of the sync: its rows come after the rows of the sync.
export const pruneAfter = async (deps: ShowPrune & { readonly prune: Prune }, request: PruneRequest, record: RecordChanges): Promise<PruneOutcome> => {
  const outcome = await deps.prune({ ...request, recordChanges: record });
  showPruned(deps, outcome, request.dryRun);
  return outcome;
};

export type RunPruneDeps = ShowPrune & {
  readonly prune: Prune;
  readonly openChangeLog: OpenChangeLog;
  // The files that earlier runs could not move or delete, tried again before the prune.
  readonly retry: RetryAside;
  readonly clock: Clock;
  readonly changeFile: (path: string) => string;
};

export type RunPrune = (request: PruneRequest & { readonly keepRunsDays?: number }) => Promise<PruneOutcome>;

// `ask-marcel-office-sync prune`: its own change file, under its own start time. A dry run tries nothing again and
// writes nothing.
export const createRunPrune =
  (deps: RunPruneDeps): RunPrune =>
  async (request) => {
    const log = deps.openChangeLog({ startedAt: deps.clock.nowIso(), dryRun: request.dryRun });
    if (!request.dryRun) await deps.retry();
    const outcome = await pruneAfter(deps, request, log.record);
    const changes = await log.close(request.keepRunsDays ?? DEFAULT_KEEP_RUNS_DAYS);
    if (changes !== undefined) deps.prompt.show(deps.changeFile(changes));
    return outcome;
  };
