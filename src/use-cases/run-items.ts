import { isResting, sourceOfKey, withSource } from '../domain/chosen-sources.ts';
import type { ChosenSource, Part } from '../domain/chosen-sources.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { sourceKey, sourceLabel } from '../domain/sync-state.ts';
import { IN_PLAIN_WORDS, stopsTheRun } from './first-copy.ts';
import type { FirstCopy, SettledRun } from './first-copy.ts';
import type { StepError } from './ports/step-error.ts';
import type { RunFailure, RunSyncDeps } from './run-sync.ts';
import type { SourceRun } from './sync-site.ts';

// The sources of a run, each in its turn: what a refusal costs, and which libraries or channels an update
// takes of a site or a team.

export type RunOutcome = Result<ReadonlyArray<SourceRun>, RunFailure>;

export const stoppedAfter = (ran: ReadonlyArray<SourceRun>, error: StepError): Result<never, RunFailure> => err({ ...error, ran });

const chooseFirst = (message: string): Result<never, StepError> => err({ step: 'sync', cause: IN_PLAIN_WORDS, message });

// One source of a run: what names it, how to read it, and which of its libraries or channels the copy
// holds afterwards. A step that has nothing to ask for today answers with nothing.
export type Item = {
  readonly source: ChosenSource;
  readonly step: () => Promise<Result<SourceRun | undefined, StepError>>;
  readonly landed?: () => Promise<ReadonlyArray<string>>;
};

const NOTHING_LANDED = async (): Promise<ReadonlyArray<string>> => [];

export const show = (deps: RunSyncDeps, source: string, error: StepError): void => {
  deps.prompt.show(error.cause === IN_PLAIN_WORDS ? error.message : deps.view.sourceFailed(source, error.step, error.message));
};

const settledItem = async (
  copy: FirstCopy,
  source: ChosenSource,
  outcome: Result<SourceRun | undefined, StepError>,
  landed: () => Promise<ReadonlyArray<string>>
): Promise<Result<SettledRun, StepError>> => {
  if (!outcome.ok) return copy.settle(source, outcome, landed);
  return outcome.value === undefined ? ok({}) : copy.settle(source, ok(outcome.value), landed);
};

// Each source in turn. One that is refused is named, counted and passed over, unless it is the only one
// that was chosen; a sign-in that ended or a full disk stops the run, since every source after it would
// fail the same way.
export const runInTurn = async (deps: RunSyncDeps, copy: FirstCopy, items: ReadonlyArray<Item>, alone: boolean, before: ReadonlyArray<SourceRun> = []): Promise<RunOutcome> => {
  const summaries: SourceRun[] = [...before];
  for (const { source, step, landed } of items) {
    const outcome = await step();
    const settled = await settledItem(copy, source, outcome, landed ?? NOTHING_LANDED);
    if (!settled.ok) return stoppedAfter(summaries, settled.error);
    const { run, error } = settled.value;
    if (error !== undefined && (alone || stopsTheRun(error))) return stoppedAfter(summaries, error);
    if (error !== undefined) show(deps, sourceLabel(source), error);
    if (run !== undefined) summaries.push(run);
  }
  return ok(summaries);
};

export type Holder = {
  readonly source: ChosenSource;
  readonly saved: () => Promise<ReadonlyArray<Part>>;
  readonly list: () => Promise<Result<ReadonlyArray<Part>, StepError>>;
  readonly sync: (parts: ReadonlyArray<Part>) => Promise<Result<SourceRun, StepError>>;
};

const both = (saved: ReadonlyArray<Part>, added: ReadonlyArray<Part>): ReadonlyArray<Part> => [...saved, ...added.filter((part) => !saved.some((one) => one.id === part.id))];

export const partOf = (part: Part): Part => ({ id: part.id, name: part.name });

// Which libraries or channels to take is the person's to say: none is taken by a run that nobody watches,
// unless there is only one.
const chooseParts = (source: ChosenSource): Result<never, StepError> => {
  const parts = source.kind === 'site' ? 'libraries' : 'channels';
  return chooseFirst(`You have not chosen the ${parts} of ${source.name} yet. Run ask-marcel-office-sync, choose ${source.name}, then its ${parts}.`);
};

// A copy that version 0.3.0 left without what was chosen of a source. The one part there is, is taken; of
// several nobody can say which was chosen, so the person chooses again.
const chooseAgain = (name: string): Result<never, StepError> =>
  chooseFirst(`Nothing of ${name} is in your copy: the first copy was interrupted. Run ask-marcel-office-sync, choose ${name} again, and it brings the rest.`);

// Why a run that nobody watches takes none of several libraries or channels, when nobody said which.
const undecided = (entry: ChosenSource | undefined, source: ChosenSource, listed: ReadonlyArray<Part>): Result<never, StepError> | undefined => {
  if (listed.length <= 1) return undefined;
  if (entry === undefined) return chooseAgain(source.name);
  return entry.open === true ? chooseParts(entry) : undefined;
};

const syncDue = async (deps: RunSyncDeps, holder: Holder, saved: ReadonlyArray<Part>, chosen: ReadonlyArray<Part>): Promise<Result<SourceRun | undefined, StepError>> => {
  const due = both(saved, chosen.filter((part) => !isResting(part, deps.today())).map(partOf));
  return due.length === 0 ? ok(undefined) : holder.sync(due);
};

// A site or a team in an update: the libraries or channels the copy holds, and those that were chosen and
// are still missing.
export const refreshHolder = async (deps: RunSyncDeps, copy: FirstCopy, holder: Holder): Promise<Result<SourceRun | undefined, StepError>> => {
  const entry = sourceOfKey(copy.held(), sourceKey(holder.source));
  const saved = await holder.saved();
  if (entry === undefined && saved.length > 0) return holder.sync(saved);
  if (entry?.parts !== undefined) return syncDue(deps, holder, saved, entry.parts);
  const listed = await holder.list();
  if (!listed.ok) return saved.length === 0 ? listed : holder.sync(saved);
  const unsaid = undecided(entry, holder.source, listed.value);
  if (unsaid !== undefined) return unsaid;
  const kept = await copy.change((now) => withSource(now, { ...(entry ?? holder.source), open: undefined, parts: listed.value.map(partOf) }));
  return kept.ok ? holder.sync(both(saved, listed.value)) : kept;
};

export const idsOf = (parts: ReadonlyArray<Part>): ReadonlyArray<string> => parts.map((part) => part.id);

// What was chosen of a site or a team, written down before it is read. A list that was refused leaves the
// entry as it stands, with the question still open when there was one.
export const keptParts = async <T extends Part>(
  copy: FirstCopy,
  source: ChosenSource,
  listed: Result<ReadonlyArray<T>, StepError>
): Promise<Result<ReadonlyArray<T>, StepError>> => {
  if (!listed.ok) return listed;
  const kept = await copy.change((now) => withSource(now, { ...source, parts: listed.value.map(partOf) }));
  return kept.ok ? listed : kept;
};
