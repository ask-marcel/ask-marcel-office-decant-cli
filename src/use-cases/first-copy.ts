import {
  changedSource,
  datedOn,
  NOTHING_CHOSEN,
  hasNoAccess,
  isDone,
  isResting,
  justLostAccess,
  missingOfAsked,
  missingOfSource,
  missesItsList,
  partsMissing,
  partsMissingOf,
  refusedOn,
  sourceOfKey,
  withAsked,
  withSource,
  withoutAsked,
  withoutPeople,
  withoutSource,
} from '../domain/chosen-sources.ts';
import type { Asked, Chosen, ChosenSource, Part, Refusal } from '../domain/chosen-sources.ts';
import { CATEGORY_FOLDER } from '../domain/kb-category.ts';
import { PEOPLE_COMMAND } from '../domain/people-state.ts';
import { NO_ACCESS_REASON } from '../domain/report.ts';
import type { ReportEntry } from '../domain/report.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { sourceKey, sourceLabel } from '../domain/sync-state.ts';
import type { SourceKind } from '../domain/sync-state.ts';
import { isByOrderOnly } from '../domain/update-scope.ts';
import type { ChosenStore } from './chosen-store.ts';
import type { RecordProblems } from './ports/record-problems.ts';
import type { StepError } from './ports/step-error.ts';
import type { RunFailure } from './run-sync.ts';
import { namingRun, withSaved } from './stopped-run.ts';
import type { RefusedPart, SourceRun } from './sync-site.ts';

// What a run knows of the sources that were chosen and are not in the copy yet. It is written down before
// anything is read, and changed only when a source has arrived, was refused, or cannot exist.
export type FirstCopy = {
  readonly held: () => Chosen;
  // What was refused for the last time is named one time only: `told` is the run that names it, on disk before the change.
  readonly change: (change: (chosen: Chosen) => Chosen, told?: SourceRun) => Promise<Result<void, StepError>>;
  // What one source came to: the run to report for it, or nothing when there is nothing to say.
  readonly settle: (source: ChosenSource, outcome: Result<SourceRun, StepError>, landed: () => Promise<ReadonlyArray<string>>) => Promise<Result<SettledRun, RunFailure>>;
  // The same for a list of sources that was refused.
  readonly refuse: (asked: Asked, error: StepError) => Promise<Result<SettledRun, RunFailure>>;
  readonly missing: () => ReadonlyArray<string>;
  // The runs with a failure for each source that is still missing and that no run names yet.
  readonly named: (ran: ReadonlyArray<SourceRun>) => ReadonlyArray<SourceRun>;
};

// `unlisted` is said on the screen, and stops nothing: the source itself was synced.
export type SettledRun = { readonly run?: SourceRun; readonly error?: StepError; readonly unlisted?: StepError };

// What a lapsed sign-in fails with. It ends a run where any other refusal does not, since every source
// after it would fail the same way.
const SIGNED_OUT = 'auth';

// A disk that takes no more writes: every source after this one would fail the same way.
const FULL_DISK = /\b(?:ENOSPC|EDQUOT|EROFS)\b/;

export const stopsTheRun = (error: StepError): boolean => error.cause === SIGNED_OUT || (error.cause === 'write-failed' && FULL_DISK.test(error.message));

// The answer of the person to which libraries or channels to take is no choice. Only a site or a team that is the
// one thing chosen is asked about.
const NO_CHOICE = 'bad-choice';
const QUESTIONS = new Set(['pickLibraries', 'pickChannels']);

// The list came, and it holds nothing of what was chosen.
const NOTHING_THERE = new Set(['no-library', 'no-channel']);

const FORBIDDEN = 403;

type Named = { readonly kind: SourceKind; readonly id: string; readonly name: string };

const failedRun = (source: Named, name: string, reason: string): SourceRun => ({
  id: sourceKey(source),
  kind: source.kind,
  source: name,
  summary: { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 1, queued: 0 },
  notes: { skipped: [], failed: [{ path: name, reason }], givenUp: [], archived: [], ...(isByOrderOnly(source.kind) ? { askAgain: PEOPLE_COMMAND } : {}) },
});

const refusedForGood = (message: string): string => `Microsoft refused it on three different days, so it is asked again only once a day: ${message}`;

// A refusal of the third day is told one time: as no access for a 403, and as given up for any other.
const withLastRefusal = (run: SourceRun, note: ReportEntry, status: number | undefined, message: string): SourceRun => {
  const { summary, notes } = run;
  if (status === FORBIDDEN)
    return { ...run, summary: { ...summary, skipped: summary.skipped + 1 }, notes: { ...notes, skipped: [...notes.skipped, { ...note, reason: NO_ACCESS_REASON }] } };
  const told = { ...note, reason: refusedForGood(message) };
  return { ...run, notes: { ...notes, givenUp: [...notes.givenUp, told], gaveUp: [...(notes.gaveUp ?? []), told] } };
};

const quiet = (source: Named, name: string): SourceRun => {
  const run = failedRun(source, name, '');
  return { ...run, summary: { ...run.summary, failed: 0 }, notes: { ...run.notes, failed: [] } };
};

const withoutNote = (run: SourceRun, path: string): SourceRun => {
  const kept = (notes: ReadonlyArray<ReportEntry>): ReadonlyArray<ReportEntry> => notes.filter((note) => note.path !== path);
  const [skipped, failed] = [kept(run.notes.skipped), kept(run.notes.failed)];
  const summary = {
    ...run.summary,
    skipped: run.summary.skipped - (run.notes.skipped.length - skipped.length),
    failed: run.summary.failed - (run.notes.failed.length - failed.length),
  };
  return { ...run, summary, notes: { ...run.notes, skipped, failed } };
};

const withFailure = (run: SourceRun, note: ReportEntry): SourceRun => ({
  ...run,
  summary: { ...run.summary, failed: run.summary.failed + 1 },
  notes: { ...run.notes, failed: [...run.notes.failed, note] },
});

// A source the run did not get to: it stopped before, or was told to leave that kind out.
const NOT_REACHED = 'failed at sync: not in the copy yet, and this run did not ask for it; the next update does';

const withStatus = (message: string, status: number | undefined): string => (status === undefined || message.includes(`HTTP ${status}`) ? message : `${message} (HTTP ${status})`);

const COULD_NOT: Readonly<Partial<Record<SourceKind, string>>> = {
  site: 'its documents could not be listed',
  team: 'its posts could not be listed',
};

const partReason = (kind: SourceKind, refused: RefusedPart): string => `${COULD_NOT[kind] ?? 'it could not be listed'}: ${withStatus(refused.message, refused.status)}`;

// The run of a source as it reads once the parts Microsoft refused are weighed: not complete until the
// third day, then no access one time, then nothing.
const partTold = (held: ChosenSource, run: SourceRun, before: Part, after: Part, refused: RefusedPart, reason: string): SourceRun => {
  // The ids of a channel, as each row about a full channel has them: two channels can have one name.
  const ids = held.kind === 'team' ? { teamId: held.id, channelId: before.id } : {};
  const note = { path: before.name, reason, place: before.name, ...ids };
  if (hasNoAccess(before)) return run;
  return justLostAccess(before, after) ? withLastRefusal(run, note, refused.status, reason) : withFailure(run, note);
};

// No answer to this one thing: the sign-in, a request that took too long, and too many requests.
const PASSING = new Set([401, 408, 429]);

// Whether Microsoft answered no to this one thing. Only such an answer counts as a day: a network that is
// down, a busy service or one that is out would otherwise make every source final at the same time.
const lasts = ({ status }: Pick<RefusedPart, 'status'>): boolean => status !== undefined && status >= 400 && status < 500 && !PASSING.has(status);

const refusedPart = (part: Part, refused: RefusedPart | undefined, today: string): Part => (refused === undefined || !lasts(refused) ? part : refusedOn(part, today));

type Settling = { readonly today: string; readonly landed: ReadonlySet<string>; readonly refused: ReadonlyMap<string, RefusedPart> };

const settledParts = (held: ChosenSource, run: SourceRun, settling: Settling): { readonly source: ChosenSource | undefined; readonly run: SourceRun } => {
  if (held.parts === undefined) return { source: held.kind === 'site' || held.kind === 'team' ? held : undefined, run };
  const left = held.parts.filter((part) => !settling.landed.has(part.id));
  // Every row of the run itself goes first, so that of two parts with one name each keeps its own.
  let told = left.filter((part) => settling.refused.has(part.id)).reduce((before, part) => withoutNote(before, part.name), run);
  const parts = left.map((part) => {
    const refused = settling.refused.get(part.id);
    if (refused === undefined) return part;
    const reason = partReason(held.kind, refused);
    const after = { ...refusedPart(part, refused, settling.today), reason };
    told = partTold(held, told, part, after, refused, reason);
    return after;
  });
  const after = { ...held, parts };
  return { source: isDone(after) ? undefined : after, run: told };
};

const withoutDone = (chosen: Chosen, key: string): Chosen => {
  const held = sourceOfKey(chosen, key);
  return held === undefined || isDone(held) ? withoutSource(chosen, key) : chosen;
};

const unchanged = async (): Promise<Result<void, StepError>> => ok(undefined);

export const askedKey = (asked: Asked): string => sourceKey(askedSource(asked));

// The cause of a refusal whose message is a whole sentence for the person who reads it.
export const IN_PLAIN_WORDS = 'choose-again';

const errorText = (error: StepError): string => (error.cause === IN_PLAIN_WORDS ? error.message : `failed at ${error.step}: ${withStatus(error.message, error.status)}`);

// A whole source, or a list of them, that was refused: how it is told, from what it was before.
const refusalTold = (source: Named, name: string, before: Refusal, after: Refusal, error: StepError): SettledRun => {
  const told = withSaved(quiet(source, name), error.saved);
  if (hasNoAccess(before)) return error.saved === undefined ? {} : { run: told };
  if (justLostAccess(before, after)) return { run: withLastRefusal(told, { path: name, reason: '', place: name }, error.status, errorText(error)) };
  return { run: withSaved(failedRun(source, name, errorText(error)), error.saved), error };
};

const afterRefusal = <T extends Refusal>(entry: T, error: StepError, today: string): T => ({ ...(lasts(error) ? refusedOn(entry, today) : entry), reason: errorText(error) });

// A source that was synced while the list of what was chosen of it later was refused.
const listTold = (run: SourceRun, before: ChosenSource, after: ChosenSource, error: StepError): SourceRun => {
  const name = sourceLabel(before);
  const note = { path: name, reason: errorText(error), place: name };
  if (hasNoAccess(before)) return run;
  return justLostAccess(before, after) ? withLastRefusal(run, note, error.status, errorText(error)) : withFailure(run, note);
};

const settledSource = (held: ChosenSource, run: SourceRun, settling: Settling): SettledRun & { readonly source: ChosenSource | undefined; readonly run: SourceRun } => {
  const { unlisted, ...synced } = run;
  const settled = settledParts(held, synced, settling);
  if (unlisted === undefined || settled.source === undefined) return settled;
  const after = afterRefusal(settled.source, unlisted, settling.today);
  return { source: after, run: listTold(settled.run, held, after, unlisted), ...(hasNoAccess(after) ? {} : { unlisted }) };
};

// A kind taken whole is named after its folder, as a source of that folder that failed would be.
const askedName = (asked: Asked): string => {
  const folders: Readonly<Partial<Record<SourceKind, string>>> = CATEGORY_FOLDER;
  return asked.ask['every'] === undefined ? asked.name : (folders[asked.kind] ?? asked.name);
};

const askedSource = (asked: Asked): Named => ({ kind: asked.kind, id: `asked:${JSON.stringify(asked.ask)}`, name: askedName(asked) });

// The rows of what is still missing: one for each library or channel that is known, and one for a
// list still to be read.
const rowsOf = (name: string, entry: Refusal, missing: ReadonlyArray<Part>, whole: boolean): ReadonlyArray<ReportEntry> => [
  ...(whole ? [{ path: name, reason: entry.reason ?? NOT_REACHED }] : []),
  ...missing.map((part) => ({ path: part.name, reason: part.reason ?? NOT_REACHED, place: part.name })),
];

type Left = { readonly source: Named; readonly name: string; readonly rows: ReadonlyArray<ReportEntry> };

const leftOf = (chosen: Chosen): ReadonlyArray<Left> => [
  ...chosen.asked
    .filter((one) => missingOfAsked(one).length > 0)
    .map((one) => ({ source: askedSource(one), name: askedName(one), rows: rowsOf(askedName(one), one, partsMissing(one.of), one.of === undefined) })),
  ...chosen.sources
    .filter((one) => missingOfSource(one).length > 0)
    .map((one) => ({ source: one, name: sourceLabel(one), rows: rowsOf(sourceLabel(one), one, partsMissingOf(one), missesItsList(one)) })),
];

// The run of a source with a row for each part of it that is missing and that it does not name yet.
const withRows = (run: SourceRun, { rows }: Left): SourceRun => {
  const known = new Set(run.notes.failed.map((note) => note.path));
  return rows.filter((row) => !known.has(row.path)).reduce(withFailure, run);
};

// The next run names what failed again, so only the rest has to be on disk before the change.
const recordLast = async (record: RecordProblems | undefined, told: SourceRun | undefined): Promise<Result<void, StepError>> =>
  told === undefined || record === undefined ? ok(undefined) : record({ kind: told.kind, source: told.source, notes: { ...told.notes, failed: [] } });

export const openFirstCopy = async (store: ChosenStore, today: string, dryRun: boolean, record?: RecordProblems): Promise<Result<FirstCopy, StepError>> => {
  const loaded = await store.load();
  if (!loaded.ok) return loaded;
  let chosen = loaded.value;
  const change: FirstCopy['change'] = async (next, last) => {
    const changed = datedOn(withoutPeople(next(chosen)), today);
    if (JSON.stringify(changed) === JSON.stringify(chosen)) return unchanged();
    const recorded = await recordLast(record, last);
    if (!recorded.ok) return recorded;
    chosen = changed;
    return dryRun ? unchanged() : store.save(chosen);
  };
  // An earlier version kept the people directory.
  const cleaned = chosen.sources.some(({ kind }) => kind === 'people') ? await change((now) => now) : ok(undefined);
  if (!cleaned.ok) return cleaned;
  const atFirst = chosen;
  const told = async (next: (chosen: Chosen) => Chosen, settled: SettledRun): Promise<Result<SettledRun, RunFailure>> => {
    const kept = await change(next, settled.run);
    if (kept.ok) return ok(settled);
    // What the source could not get is in the report of the run that stops here too.
    const ran = namingRun(settled.run);
    return err(ran.length === 0 ? kept.error : { ...kept.error, ran });
  };
  const failedSource = async (source: ChosenSource, error: StepError): Promise<Result<SettledRun, RunFailure>> => {
    const key = sourceKey(source);
    const failed: SettledRun = { run: withSaved(failedRun(source, sourceLabel(source), errorText(error)), error.saved), error };
    // A wrong answer leaves what was chosen as it was before this run.
    if (error.cause === NO_CHOICE && QUESTIONS.has(error.step)) return told(() => atFirst, failed);
    // The whole list of the chats came, and the name is no chat in it: it is said, and only the name goes.
    if (error.cause === NO_CHOICE) return told((now) => withoutSource(now, key), failed);
    if (NOTHING_THERE.has(error.cause)) return told((now) => withoutDone(now, key), failed);
    const before = sourceOfKey(chosen, key);
    if (before === undefined) return ok(failed);
    const after = afterRefusal(before, error, today);
    const settled = await told((now) => changedSource(now, key, () => after), refusalTold(source, sourceLabel(source), before, after, error));
    // A run that stops here says why it stopped, and not that its last note did not write either.
    return stopsTheRun(error) ? ok({ error }) : settled;
  };
  return ok({
    held: () => chosen,
    change,
    settle: async (source, outcome, landed) => {
      if (!outcome.ok) return failedSource(source, outcome.error);
      const key = sourceKey(source);
      const held = sourceOfKey(chosen, key);
      if (held === undefined) return ok({ run: outcome.value });
      const refused = new Map((outcome.value.refusedParts ?? []).map((part) => [part.id, part]));
      const settled = settledSource(held, outcome.value, { today, landed: new Set(await landed()), refused });
      return told((now) => (settled.source === undefined ? withoutSource(now, key) : changedSource(now, key, () => settled.source ?? held)), {
        run: settled.run,
        unlisted: settled.unlisted,
      });
    },
    refuse: async (asked, error) => {
      const after = afterRefusal(asked, error, today);
      return told((now) => withAsked(now, after), refusalTold(askedSource(asked), askedName(asked), asked, after, error));
    },
    missing: () => [...chosen.asked.flatMap(missingOfAsked), ...chosen.sources.flatMap(missingOfSource)],
    named: (ran) => {
      const left = leftOf(chosen);
      const byKey = new Map(left.map((one) => [sourceKey(one.source), one]));
      const known = ran.map((run) => {
        const one = byKey.get(run.id);
        return one === undefined ? run : withRows(run, one);
      });
      const others = left.filter((one) => !ran.some((run) => run.id === sourceKey(one.source)));
      return [...known, ...others.map((one) => withRows(quiet(one.source, one.name), one))];
    },
  });
};

// A run with no file to keep what was chosen in, as a test of one part of a run has: nothing is kept, and
// each source tells its own outcome.
export const NO_FIRST_COPY: FirstCopy = {
  held: () => NOTHING_CHOSEN,
  change: async () => ok(undefined),
  settle: async (source, outcome) =>
    ok(outcome.ok ? { run: outcome.value } : { run: withSaved(failedRun(source, sourceLabel(source), errorText(outcome.error)), outcome.error.saved), error: outcome.error }),
  refuse: async (asked, error) => {
    const source = askedSource(asked);
    return ok({ run: failedRun(source, source.name, errorText(error)), error });
  },
  missing: () => [],
  named: (ran) => ran,
};

// The groups or sites whose own list was refused, as they stand after one more refusal.
export type PartRefusal = { readonly part: Part; readonly step: string; readonly status?: number; readonly message: string };

const reasonOf = ({ step, message, status }: PartRefusal): string => `failed at ${step}: ${withStatus(message, status)}`;

export const refusedParts = (asked: Asked, refused: ReadonlyArray<PartRefusal>, today: string): ReadonlyArray<Part> => {
  const known = new Map((asked.of ?? []).map((part) => [part.id, part]));
  const again = refused.map((one) => ({ ...refusedPart(known.get(one.part.id) ?? one.part, { ...one, id: one.part.id }, today), reason: reasonOf(one) }));
  const resting = (asked.of ?? []).filter((part) => isResting(part, today) && !again.some((one) => one.id === part.id));
  return [...resting, ...again];
};

// What to say of the groups or sites that had their last refusal in this run.
export const lostParts = (asked: Asked, after: ReadonlyArray<Part>, refused: ReadonlyArray<PartRefusal>): SourceRun | undefined => {
  const known = new Map((asked.of ?? []).map((part) => [part.id, part]));
  const lost = after.filter((part) => justLostAccess(known.get(part.id) ?? {}, part));
  if (lost.length === 0) return undefined;
  const source = askedSource(asked);
  const refusals = new Map(refused.map((one) => [one.part.id, one]));
  const told = (run: SourceRun, part: Part): SourceRun => withLastRefusal(run, { path: part.name, reason: '', place: part.name }, refusals.get(part.id)?.status, part.reason ?? '');
  return lost.reduce(told, quiet(source, source.name));
};

export const resolvedAsk = (chosen: Chosen, asked: Asked, found: ReadonlyArray<ChosenSource>, of: ReadonlyArray<Part>): Chosen => {
  const listed = found.reduce(withSource, chosen);
  return of.length === 0 ? withoutAsked(listed, asked) : withAsked(listed, { ...asked, of });
};
