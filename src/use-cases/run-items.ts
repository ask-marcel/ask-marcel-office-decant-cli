import { isDone, isResting, owesItsList, sourceOfKey, withListed } from '../domain/chosen-sources.ts';
import type { ChosenSource, Part } from '../domain/chosen-sources.ts';
import { safeSegment } from '../domain/kb-path.ts';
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

// The error brings the source that could not be settled itself.
export const stoppedAfter = (ran: ReadonlyArray<SourceRun>, error: RunFailure): Result<never, RunFailure> => err({ ...error, ran: [...ran, ...(error.ran ?? [])] });

const chooseFirst = (message: string): StepError => ({ step: 'sync', cause: IN_PLAIN_WORDS, message });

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
  landed: () => Promise<ReadonlyArray<string>> = NOTHING_LANDED
): Promise<Result<SettledRun, RunFailure>> => {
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
    const settled = await settledItem(copy, source, outcome, landed);
    if (!settled.ok) return stoppedAfter(summaries, settled.error);
    const { run, error, unlisted } = settled.value;
    if (error !== undefined && (alone || stopsTheRun(error))) return stoppedAfter(summaries, error);
    const told = error ?? unlisted;
    if (told !== undefined) show(deps, sourceLabel(source), told);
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
const chooseParts = (source: ChosenSource): StepError => {
  const parts = source.kind === 'site' ? 'libraries' : 'channels';
  return chooseFirst(`You have not chosen the ${parts} of ${source.name} yet. Run ask-marcel-office-sync, choose ${source.name}, then its ${parts}.`);
};

// A copy that version 0.3.0 left without what was chosen of a source. The one part there is, is taken; of
// several nobody can say which was chosen, so the person chooses again.
const chooseAgain = (name: string): Result<never, StepError> =>
  err(chooseFirst(`Nothing of ${name} is in your copy: the first copy was interrupted. Run ask-marcel-office-sync, choose ${name} again, and it brings the rest.`));

// The libraries or channels that an update takes of a list, by what was chosen: those named, all of them, or
// the only one there is. Several that nobody chose from are left to the person.
type Taken = { readonly parts: ReadonlyArray<Part>; readonly of: ChosenSource; readonly unsaid?: StepError };

// By its id, or by the folder that holds it when the record of its source is lost.
const isWanted = ({ wanted = [] }: ChosenSource, { id, name }: Part): boolean => wanted.includes(id) || wanted.includes(safeSegment(name));

const takenOf = (entry: ChosenSource, listed: ReadonlyArray<Part>): Taken => {
  const unsaid = entry.open === true && listed.length > 1 ? chooseParts(entry) : undefined;
  const takesAll = unsaid === undefined && (entry.open === true || entry.wanted === undefined);
  const parts = takesAll ? listed : listed.filter((part) => isWanted(entry, part));
  // What the person has still to say stays chosen, beside the libraries that were named.
  return { parts, of: unsaid === undefined ? entry : { ...entry, open: undefined }, unsaid };
};

const listedInto = async (copy: FirstCopy, source: ChosenSource, parts: ReadonlyArray<Part>): Promise<Result<void, StepError>> =>
  copy.change((now) => withListed(now, source, parts.map(partOf)));

// The list of a source, read for what was chosen of it. Answers with why it brought nothing, if so.
const readList = async (deps: RunSyncDeps, copy: FirstCopy, holder: Holder, entry: ChosenSource): Promise<Result<StepError | undefined, StepError>> => {
  if (!owesItsList(entry) || isResting(entry, deps.today())) return ok(undefined);
  const listed = await holder.list();
  if (!listed.ok) return stopsTheRun(listed.error) ? listed : ok(listed.error);
  const { parts, of, unsaid } = takenOf(entry, listed.value);
  if (unsaid !== undefined && parts.length === 0) return ok(unsaid);
  const kept = await listedInto(copy, of, parts);
  return kept.ok ? ok(unsaid) : kept;
};

const firstOfOld = async (copy: FirstCopy, holder: Holder): Promise<Result<SourceRun, StepError>> => {
  const listed = await holder.list();
  if (!listed.ok) return listed;
  if (listed.value.length > 1) return chooseAgain(holder.source.name);
  const kept = await listedInto(copy, holder.source, listed.value);
  return kept.ok ? holder.sync(listed.value) : kept;
};

// The libraries or channels due now: those the copy holds, and those that were chosen and are still missing.
// With `unread`, why the list was not read: it costs what it was read for, and none of these.
const syncDue = async (deps: RunSyncDeps, holder: Holder, saved: ReadonlyArray<Part>, entry: ChosenSource, unread: StepError | undefined): ReturnType<Item['step']> => {
  const chosen = (entry.parts ?? []).filter((part) => !isResting(part, deps.today())).map(partOf);
  const due = both(saved, chosen);
  if (due.length === 0 && unread !== undefined) return err(unread);
  if (due.length === 0 && !isDone(entry)) return ok(undefined);
  const run = await holder.sync(due);
  return run.ok && unread !== undefined ? ok({ ...run.value, unlisted: unread }) : run;
};

// A site or a team in an update.
export const refreshHolder = async (deps: RunSyncDeps, copy: FirstCopy, holder: Holder): ReturnType<Item['step']> => {
  const key = sourceKey(holder.source);
  const saved = await holder.saved();
  const entry = sourceOfKey(copy.held(), key);
  if (entry === undefined) return saved.length > 0 ? holder.sync(saved) : firstOfOld(copy, holder);
  const read = await readList(deps, copy, holder, entry);
  return read.ok ? syncDue(deps, holder, saved, sourceOfKey(copy.held(), key) ?? entry, read.value) : read;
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
  const kept = await listedInto(copy, source, listed.value);
  return kept.ok ? listed : kept;
};
