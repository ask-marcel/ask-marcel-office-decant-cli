import { addressKindOf } from '../domain/address-kind.ts';
import type { Change } from '../domain/change-row.ts';
import { extensionOf, planFile } from '../domain/conversion-plan.ts';
import { INDEX_FILE } from '../domain/index-page.ts';
import { libraryIndexPage } from '../domain/library-index.ts';
import { movedPath, sweptFolders, underMoved } from '../domain/drive-folders.ts';
import type { FolderMove } from '../domain/drive-folders.ts';
import { goneItem, sameVersion } from '../domain/drive-item.ts';
import { fileChange, fileGone } from '../domain/file-change.ts';
import type { ItemOf } from '../domain/item-change.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import { categoryFolderOf } from '../domain/kb-category.ts';
import { disambiguateSegment, idHash, safeRelPath, safeSegment, sameIgnoringCase } from '../domain/kb-path.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import { PEOPLE_NAME, emptyPeopleState, parsePeopleState } from '../domain/people-state.ts';
import type { PeopleState } from '../domain/people-state.ts';
import { hasMembers, peopleLinksOf, renderSiteMembers } from '../domain/site-members.ts';
import type { DriveState, SiteRef, SiteState } from '../domain/site-state.ts';
import type { SourceKind } from '../domain/sync-state.ts';
import {
  belongsToAnotherSite,
  emptySiteState,
  forgetFailure,
  forgetItem,
  ownOutputs,
  parseSiteState,
  recordItem,
  rememberFailure,
  serializeSiteState,
  withDrive,
} from '../domain/site-state.ts';
import { CARRIED_MENDED, mendedRemark } from '../domain/mended-notes.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { FrontMatterField } from '../domain/front-matter.ts';
import { peekAt } from './peek-at.ts';
import { folderFor } from './folder-owner.ts';
import type { OwnerOf } from './folder-owner.ts';
import { tried } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import { dayOfRun, forgetSwept, givenUp, isBusy, isBusyKind, nextFailure } from '../domain/retry-policy.ts';
import {
  UNREAD,
  forgetAttempts,
  gaveUpNotes as gaveUpAttempts,
  givenUpNotes as givenUpAttempts,
  heldAttempts,
  isGivenUp,
  isLeftAlone,
  triedReads,
} from '../domain/retry-ledger.ts';
import type { Attempts, TriedReads, Unread } from '../domain/retry-ledger.ts';
import type { RetryEntry } from '../domain/retry-policy.ts';
import { latestById, narrows, widens } from '../domain/sync-window.ts';
import { reachingBack } from '../domain/prune-mark.ts';
import { buildWorklist, goneFromListing, withinReach } from '../domain/worklist.ts';
import type { ReportEntry, ReportNotes, ReportRun } from '../domain/report.ts';
import { appendReportRun, hasSomethingToReport, partEntries, skipReason, unreadReason } from '../domain/report.ts';
import type { Manifest, ManifestEntry, WorkItem } from '../domain/worklist.ts';
import type { RunSummary } from '../domain/run-summary.ts';
import { causeKind } from '../domain/utilities/cause-kind.ts';
import { textsAskedAgain } from '../domain/wrong-letters.ts';
import type { ConvertFile, ConvertOutcome } from './convert-file.ts';
import { sweepDrive } from './enumerate-drive.ts';
import { expiredCursor, notFound } from './graph-status.ts';
import { inPool } from './in-pool.ts';
import { askAgain, countRepaired, lackingNotes, shownLacking } from './lacking-notes.ts';
import type { AskedAgain } from './lacking-notes.ts';
import { mendCarried, mendPages, unmended, wrongPages } from './mend-carried.ts';
import type { WrongPage } from './mend-carried.ts';
import type { DriveSweep } from './enumerate-drive.ts';
import { heldOwnAddresses } from './own-addresses.ts';
import { saveStateWith } from './paced-states.ts';
import type { SaveState, SavesState } from './paced-states.ts';
import type { Clock } from './ports/clock.ts';
import type { DriveReader, DriveReaderError, DriveSummary } from './ports/drive-reader.ts';
import type { Repairs } from './repairs.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { Progress } from './ports/progress.ts';
import type { StepError } from './ports/step-error.ts';
import { readState } from './state-file.ts';
import { heldInPlace, letGo, putAside, putBack, setAside, withEarlier } from './put-aside.ts';
import { recordAll } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';
import { refusedStep } from './refused-step.ts';
import { stampIds } from './stamp-ids.ts';
import type { SetAside, WriteDown } from './put-aside.ts';

export const STATE_FILE_NAME = '.sync-state.json';

export type SyncSiteDeps = {
  // How the state is saved after each item. Absent, it is written each time.
  readonly saveState?: SaveState;
  // How the one try a day of an item out of tries is made. Absent, it is made like any other.
  readonly lastTries?: LastTries;
  readonly reader: DriveReader;
  readonly files: Files;
  readonly convertFile: ConvertFile;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly progress: Progress;
  readonly kbRoot: string;
  // The zone the knowledge base counts its days in, which the library page lists each document under.
  readonly timezone: string;
  // Where the files this sync lets go that would not move under the archive are written down, so a
  // later run moves them. Absent, such a file is only logged.
  readonly writeDown?: WriteDown;
  // Where the notes are named that a one-time repair writes again.
  readonly repairs?: Pick<Repairs, 'name' | 'doubt'>;
  readonly lastRun?: string;
  readonly ownerOf?: OwnerOf;
};

export type SyncSiteInput = RunFiles & {
  readonly site: SiteRef;
  readonly drives: ReadonlyArray<DriveSummary>;
  readonly maxBytes: number;
  readonly dryRun: boolean;
  // How many items to convert at once. Each item's outputs are its own, so a window of them runs in
  // parallel and the manifest updates fold afterwards; a window interrupted re-runs, writing the
  // same bytes to the same paths.
  readonly concurrency: number;
  // Only files last edited on or after this day are converted; absent, every file is.
  readonly since?: string;
};

// Defined in the domain, where the presenter can read it too; exported here as well, where every
// source already takes it from.
export type { RunSummary };

export type RefusedPart = { readonly id: string; readonly status?: number; readonly message: string };

// What one source's run hands back. The notes used to stop at this source's own report; the global
// report needs them a level up, where every source of a run can be written to one file.
export type SourceRun = {
  // Keyed by id, not by name: two sites can carry the same display name, and a report that mistook
  // one for the other would drop the untouched one from its tail, reading as if it were clean.
  readonly id: string;
  // The kind of source, for the file of the problems of the run. `prune` is the line of a prune
  // that left files on disk, and `problems` the line of a problem file that could not be written:
  // neither is a source.
  readonly kind: SourceKind | 'prune' | 'problems' | 'pages';
  readonly source: string;
  readonly summary: RunSummary;
  readonly notes: RunNotes;
  // A line for the reader that no count says, shown under the counts of the source.
  readonly remark?: string;
  // The libraries or channels Microsoft refused to list, with the status it gave. Absent when none.
  readonly refusedParts?: ReadonlyArray<RefusedPart>;
  // Why the list of the libraries or channels chosen later was not read, while the source itself was synced.
  readonly unlisted?: StepError;
};

export type SyncSite = (input: SyncSiteInput) => Promise<Result<SourceRun, StepError>>;

const EMPTY: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const add = (left: RunSummary, right: Partial<RunSummary>): RunSummary => ({
  converted: left.converted + (right.converted ?? 0),
  moved: left.moved + (right.moved ?? 0),
  archived: left.archived + (right.archived ?? 0),
  skipped: left.skipped + (right.skipped ?? 0),
  failed: left.failed + (right.failed ?? 0),
  queued: left.queued + (right.queued ?? 0),
});

const siteRoot = (kbRoot: string, segment: string): string => `${kbRoot}/${segment}`;

const libraryRootOf = (kbRoot: string, segment: string, drive: DriveSummary): string => `${siteRoot(kbRoot, segment)}/${safeSegment(drive.name)}`;

const loadState = async (deps: ResolveSiteDeps, segment: string, site: SiteRef): Promise<Result<SiteState, StepError>> => {
  const held = await readState(deps.files, `${siteRoot(deps.kbRoot, segment)}/${STATE_FILE_NAME}`, parseSiteState, ({ kind }) =>
    deps.logger.warn('sync-state.unusable', { siteId: site.id, cause: kind })
  );
  return held.ok ? ok(held.value ?? emptySiteState(site)) : held;
};

// Two sites can share a display name, so the default path can hold someone else's file: that
// folder's own state names its real owner (`SiteState.source.id`), checked once here before
// anything is read or written under it. A collision moves this site into a disambiguated folder
// instead, the other site's file untouched; the common, uncollided case costs the one read below.
export type ResolvedSite = { readonly segment: string; readonly state: SiteState };

// Narrower than `SyncSiteDeps` on purpose: anything that needs to find a site's folder can ask,
// without owning a converter or a progress bar. `SyncSiteDeps` satisfies it as it stands.
export type ResolveSiteDeps = {
  readonly files: Files;
  readonly logger: Logger;
  readonly kbRoot: string;
  // Whose folder it is when its record does not say it. Absent, such a folder is free.
  readonly ownerOf?: OwnerOf;
};

export const resolveSite = async (deps: ResolveSiteDeps, site: SiteRef): Promise<Result<ResolvedSite, StepError>> => {
  const category = categoryFolderOf(site.webUrl);
  const defaultSegment = `${category}/${safeSegment(site.name)}`;
  const segment = `${category}/${disambiguateSegment(site.name, idHash(site.id))}`;
  const placed = await folderFor(deps, { kind: 'site', id: site.id, name: site.name }, { plain: defaultSegment, suffixed: segment });
  if (!placed.ok) return placed;
  const held = await loadState(deps, placed.value, site);
  if (!held.ok) return held;
  if (placed.value !== segment && !belongsToAnotherSite(held.value, site)) return ok({ segment: placed.value, state: held.value });
  deps.logger.warn('sync.site-name-collision', { siteId: site.id, name: site.name });
  const own = await loadState(deps, segment, site);
  return own.ok ? ok({ segment, state: own.value }) : own;
};

// `own` holds the addresses of the signed-in user, in lower case, that tell my changes from others.
// `reported` is what the libraries before this one could not get, and `later` its notes about a whole library.
export type ResolvedInput = SyncSiteInput & {
  readonly segment: string;
  readonly own: ReadonlySet<string>;
  readonly reported?: RunNotes;
  readonly later?: ReadonlyArray<ReportEntry>;
};

// What a site could not get so far, on disk before a save that stops the next run from naming it.
const recordNotes = async (input: ResolvedInput, notes: RunNotes, rows: ReadonlyArray<Change> = []): Promise<Result<void, StepError>> =>
  recordAll(input, rows, { kind: 'site', source: input.site.name, notes, later: input.later });

// What the libraries before this one and its own reads by id could not get.
const soFar = ({ reported = NO_NOTES }: ResolvedInput, { failed, gaveUp }: Queued['unplaced']): RunNotes => mergeNotes(reported, { failed, gaveUp });

const loadOwnAddresses = async (files: Files, kbRoot: string): Promise<ReadonlySet<string>> => {
  const held = await heldOwnAddresses(files, kbRoot);
  return new Set(held.map((address) => address.toLowerCase()));
};

// The library as a reader scans it, made from the state. A page that will not write is logged and
// leaves the run standing: the documents themselves already landed.
const writeLibraryIndex = async (deps: SyncSiteDeps, input: ResolvedInput, drive: DriveSummary, state: SiteState): Promise<void> => {
  if (input.dryRun) return;
  const root = libraryRootOf(deps.kbRoot, input.segment, drive);
  const path = `${root}/${INDEX_FILE}`;
  const written = await deps.files.writeText(path, libraryIndexPage(drive.name, root, state.drives[drive.id], deps.timezone));
  if (!written.ok) deps.logger.warn('index.failed', { path, cause: written.error.kind });
};

// A library Graph will not list costs itself, as a document that will not convert does: named in the
// report, with its record and cursor kept, so the next run reads it again, while the other libraries
// land. A lapsed sign-in is not such a refusal: it would fail every library, so it ends the site.
const unlisted = <T>(outcome: Result<T, StepError>): outcome is { readonly ok: false; readonly error: StepError } =>
  !outcome.ok && outcome.error.step === 'enumerate' && outcome.error.cause !== 'auth';

const unread = (
  deps: SyncSiteDeps,
  drive: DriveSummary,
  error: StepError
): Result<{ readonly state?: SiteState; readonly summary: RunSummary; readonly notes: Partial<RunNotes>; readonly mended: number }, StepError> => {
  deps.logger.warn('sync.library-unread', { driveId: drive.id, cause: error.cause });
  return ok({ mended: 0, summary: { ...EMPTY, failed: 1 }, notes: { failed: [{ path: drive.name, reason: `its documents could not be listed: ${error.message}` }] } });
};

// A run that reaches further back than the cursor of one of its libraries reads it whole and gets the old
// files again: the mark of the prune goes.
const reachedBack = (state: SiteState, input: SyncSiteInput): SiteState =>
  reachingBack(state, Object.fromEntries(input.drives.map(({ id }) => [id, state.drives[id]?.since])), input.since);

export const createSyncSite =
  (run: SyncSiteDeps): SyncSite =>
  async (rawInput) => {
    const placed = await resolveSite(run, rawInput.site);
    if (!placed.ok) return placed;
    const resolved = placed.value;
    const deps: SyncSiteDeps = { ...run, lastRun: resolved.state.lastRun };
    const input: ResolvedInput = { ...rawInput, segment: resolved.segment, own: await loadOwnAddresses(deps.files, deps.kbRoot) };
    const statePath = `${siteRoot(deps.kbRoot, resolved.segment)}/${STATE_FILE_NAME}`;
    let state = reachedBack(resolved.state, input);
    let summary = EMPTY;
    let notes = NO_NOTES;
    let mended = 0;
    const refusedParts: RefusedPart[] = [];
    let later: ReadonlyArray<ReportEntry> = [];
    for (const drive of input.drives) {
      // The libraries come in the same order in each run: one whose documents never answer would else keep
      // the later ones from their turn.
      deps.lastTries?.startAgain?.();
      const tried = await syncDrive(deps, { ...input, reported: notes, later }, drive, state, statePath);
      const outcome = unlisted(tried) ? unread(deps, drive, tried.error) : tried;
      if (!outcome.ok) return outcome;
      refusedParts.push(...refusedPartOf(drive, tried));
      later = laterOf(later, tried, outcome.value.notes);
      state = outcome.value.state ?? state;
      summary = add(summary, outcome.value.summary);
      notes = mergeNotes(notes, outcome.value.notes);
      mended += outcome.value.mended;
      // The next library can stop the run, and what this one said after its last document is in no row yet.
      const recorded = await recordNotes({ ...input, later }, notes);
      if (!recorded.ok) return recorded;
      await writeLibraryIndex(deps, input, drive, state);
    }
    const finished = { ...state, lastRun: deps.clock.nowIso() };
    const saved = await save(deps, statePath, finished, input.dryRun);
    if (!saved.ok) return saved;
    await writeReport(deps, input, siteRoot(deps.kbRoot, resolved.segment), input.site.name, summary, notes);
    await writeMembers(deps, input);
    return ok({ id: input.site.id, kind: 'site', source: input.site.name, summary, notes, ...remarkOf(mended, input.site.name), ...refusedOf(refusedParts) });
  };

const refusedPartOf = (drive: DriveSummary, tried: Result<unknown, StepError>): ReadonlyArray<RefusedPart> =>
  tried.ok ? [] : [{ id: drive.id, status: tried.error.status, message: tried.error.message }];

const laterOf = (later: ReadonlyArray<ReportEntry>, tried: Result<unknown, StepError>, notes: Partial<RunNotes>): ReadonlyArray<ReportEntry> =>
  tried.ok ? later : mergeNotes({ ...NO_NOTES, failed: later }, notes).failed;

const refusedOf = (refusedParts: ReadonlyArray<RefusedPart>): Pick<SourceRun, 'refusedParts'> => (refusedParts.length === 0 ? {} : { refusedParts });

const remarkOf = (mended: number, site: string): Pick<SourceRun, 'remark'> => {
  const remark = mendedRemark(mended, site);
  return remark === undefined ? {} : { remark };
};

export const REPORT_FILE_NAME = '_sync-report.md';

export const countsLine = (summary: RunSummary): string =>
  `${summary.converted} converted, ${summary.moved} moved, ${summary.archived} archived, ${summary.skipped} skipped, ${summary.failed} failed.`;

// The report answers "what is not in here, and why", so a run that converted everything writes
// nothing: the state file already records that it ran. A report that cannot be written is logged
// rather than failing the run, since the documents themselves already landed.
export const writeReport = async (
  deps: { readonly files: Files; readonly clock: Clock; readonly logger: Logger },
  input: { readonly dryRun: boolean },
  root: string,
  source: string,
  summary: RunSummary,
  notes: RunNotes
): Promise<void> => {
  // A log of runs: an item out of tries is named in the run that gave up on it, and not by every run
  // after. The report of the whole run is the one that lists every item still given up.
  const run: ReportRun = { source, at: deps.clock.nowIso(), counts: countsLine(summary), ...notes, givenUp: notes.gaveUp ?? [] };
  if (input.dryRun || !hasSomethingToReport(run)) return;
  const path = `${root}/${REPORT_FILE_NAME}`;
  const existing = await deps.files.readText(path);
  if (!existing.ok && existing.error.kind !== 'not-found') {
    deps.logger.warn('report.failed', { cause: existing.error.kind });
    return;
  }
  const written = await deps.files.writeText(path, appendReportRun(existing.ok ? existing.value : undefined, run));
  if (!written.ok) deps.logger.warn('report.failed', { cause: written.error.kind });
};

export const MEMBERS_FILE_NAME = '_members.md';

// The People sync's own record of the pages it wrote. Without one, or with one that cannot be read,
// the members page names people without linking them.
const loadPeople = async (files: Files, kbRoot: string): Promise<PeopleState> => {
  const text = await files.readText(`${kbRoot}/${PEOPLE_NAME}/${STATE_FILE_NAME}`);
  const parsed = text.ok ? parseJson(text.value) : undefined;
  const state = parsed?.ok ? parsePeopleState(parsed.value) : undefined;
  return state?.ok ? state.value : emptyPeopleState();
};

// A site that answers with nobody no longer says who can open it, so its page goes where anything
// the source no longer has goes. A refused read says nothing either way and keeps the page.
const archiveMembers = async (deps: SyncSiteDeps, input: ResolvedInput, path: string): Promise<void> => {
  const present = await deps.files.exists(path);
  if (!present.ok || !present.value) return;
  for (const missed of await putAside(deps, [path])) deps.logger.warn('members.archive-failed', { siteId: input.site.id, cause: missed.error.kind });
};

// Who can open the site, read once a run after its libraries. Only a SharePoint site is asked: a Loop
// workspace and a OneDrive have no group of people behind them. A read or a write that fails is
// logged and costs the run nothing.
const writeMembers = async (deps: SyncSiteDeps, input: ResolvedInput): Promise<void> => {
  if (input.dryRun || addressKindOf(input.site.webUrl) !== 'site') return;
  const found = await deps.reader.members(input.site.id);
  if (!found.ok) {
    deps.logger.warn('members.unavailable', { siteId: input.site.id, cause: found.error.kind });
    return;
  }
  const path = `${siteRoot(deps.kbRoot, input.segment)}/${MEMBERS_FILE_NAME}`;
  if (!hasMembers(found.value)) {
    await archiveMembers(deps, input, path);
    return;
  }
  const links = peopleLinksOf(await loadPeople(deps.files, deps.kbRoot), deps.kbRoot, input.segment);
  const page = renderSiteMembers(input.site, found.value, links);
  const existing = await peekAt(deps.files, path);
  if (existing.ok && existing.value === page) return;
  const written = await deps.files.writeText(path, page);
  if (!written.ok) deps.logger.warn('members.failed', { siteId: input.site.id, cause: written.error.kind });
};

const save = async (deps: SavesState, path: string, state: SiteState, dryRun: boolean): Promise<Result<void, StepError>> => {
  if (dryRun) return ok(undefined);
  const written = await saveStateWith(deps, path, () => serializeSiteState(state));
  return written.ok ? ok(undefined) : { ok: false, error: { step: 'saveState', cause: written.error.kind, message: written.error.message } };
};

type DriveOutcome = { readonly state: SiteState; readonly summary: RunSummary; readonly notes: RunNotes };

// `mended` is how many files of an older version got a part of their text that they lacked.
type DriveSynced = DriveOutcome & { readonly mended: number };

// The files of a library that lacked a part and are whole by the time it is asked, for a run that ends and for one that
// stops. `kept` is told the library as it is after each document that is saved.
const repairsOf = async (
  deps: SyncSiteDeps,
  input: ResolvedInput,
  known: DriveState | undefined
): Promise<{ readonly repaired: (now: DriveState | undefined) => Promise<number>; readonly kept: (now: DriveState) => void }> => {
  const shown = await shownLacking(deps.files, known);
  const repaired = async (now: DriveState | undefined): Promise<number> => countRepaired(deps.files, shown, known, now);
  let reached = known;
  input.beforeStop?.({ mended: async () => repaired(reached) });
  return { repaired, kept: (now) => (reached = now) };
};

const outputsIn = (held: DriveState): ReadonlyArray<string> => Object.values(held.items).flatMap((entry) => entry.outputs);

const pagesToMend = async (deps: SyncSiteDeps, held: DriveState | undefined): Promise<ReadonlyArray<WrongPage>> =>
  held === undefined || held.carriedMended === true ? [] : wrongPages(deps.files, outputsIn(held));

// The notes of the documents that an older version left without a part, while they are still to be converted again.
const nameLacking = (deps: SyncSiteDeps, held: DriveState | undefined): void => deps.repairs?.name((held?.lacking ?? []).flatMap((id) => held?.items[id]?.outputs ?? []));

const syncDrive = async (deps: SyncSiteDeps, input: ResolvedInput, drive: DriveSummary, state: SiteState, statePath: string): Promise<Result<DriveSynced, StepError>> => {
  const queued = await queueWork(deps, input, drive, state, statePath);
  if (!queued.ok) return queued;
  if (input.dryRun) return ok({ state: queued.value.state, summary: add(EMPTY, { queued: queued.value.state.drives[drive.id]?.pending.length ?? 0 }), notes: NO_NOTES, mended: 0 });
  const { repaired, kept } = await repairsOf(deps, input, queued.value.state.drives[drive.id]);
  const pages = await pagesToMend(deps, queued.value.state.drives[drive.id]);
  nameLacking(deps, queued.value.state.drives[drive.id]);
  const { unplaced } = queued.value;
  const done = await processQueue(deps, { ...input, reported: soFar(input, unplaced) }, { drive, statePath, kept }, queued.value.state);
  if (!done.ok) return done;
  const carried = await mendDrive(deps, drive.id, done.value, pages);
  input.beforeStop?.({ mended: async () => carried.mended });
  const stamped = await stampDrive(deps, drive.id, carried.outcome);
  const [before, after] = [state.drives[drive.id], stamped.state.drives[drive.id]];
  return ok({
    state: stamped.state,
    mended: carried.mended + (await repaired(after)),
    summary: add(stamped.summary, { failed: unplaced.tried }),
    notes: mergeNotes(stamped.notes, {
      failed: unplaced.failed,
      givenUp: [...givenUpNotes(after), ...givenUpAttempts(after?.unplaced)],
      gaveUp: [...gaveUpNotes(before, after), ...unplaced.gaveUp],
    }),
  });
};

// The mails that a zip or a saved mail of the library unpacked, made whole one time from the disk. A note that the
// disk refuses keeps the library owed for the next run.
const mendDrive = async (
  deps: SyncSiteDeps,
  driveId: string,
  done: DriveOutcome,
  pages: ReadonlyArray<WrongPage>
): Promise<{ readonly outcome: DriveOutcome; readonly mended: number }> => {
  const held = done.state.drives[driveId];
  if (held === undefined || held.carriedMended === true) return { outcome: done, mended: 0 };
  const [carried, read] = [await mendCarried(deps, outputsIn(held)), await mendPages(deps, pages)];
  const [mended, refused] = [carried.mended + read.mended, [...carried.refused, ...read.refused]];
  if (refused.length === 0) return { outcome: { ...done, state: withDrive(done.state, driveId, { ...held, ...CARRIED_MENDED }) }, mended };
  return { outcome: { ...done, summary: add(done.summary, { failed: refused.length }), notes: mergeNotes(done.notes, { failed: unmended(deps.kbRoot, refused) }) }, mended };
};

// The notes a library holds from before ask-marcel-office-sync kept the ids get them one time, after its queue, from
// the records, with no download. A note that will not write keeps the library owed for the next run.
const stampDrive = async (deps: SyncSiteDeps, driveId: string, done: DriveOutcome): Promise<DriveOutcome> => {
  const held = done.state.drives[driveId];
  if (held === undefined || held.idsStamped === true) return done;
  const owed = Object.entries(held.items).flatMap(([itemId, entry]) => {
    const fields: ReadonlyArray<FrontMatterField> = [
      ['item_id', itemId],
      ['drive_id', driveId],
    ];
    return entry.outputs.filter((output) => output.endsWith('.md')).map((path) => ({ label: entry.path, path, fields }));
  });
  const failed = await stampIds(deps.files, owed);
  if (failed.length > 0) return { ...done, summary: add(done.summary, { failed: failed.length }), notes: mergeNotes(done.notes, { failed }) };
  return { ...done, state: withDrive(done.state, driveId, { ...held, idsStamped: true }) };
};

const givenUpEntries = (drive: DriveState | undefined): ReadonlyArray<readonly [string, RetryEntry]> => Object.entries(drive?.retry ?? {}).filter(([, entry]) => givenUp(entry));

const noteOf = ([, entry]: readonly [string, RetryEntry]): ReportEntry => ({ path: entry.item.path, reason: entry.reason });

// Read off the ledger rather than off this run's work, because a document out of tries is precisely
// one this run did nothing about. Naming it every run is the point: it is the only thing standing
// between a file nobody can convert and a file nobody knows about. The report of the whole run
// names these; the library's own report names only the ones this run gave up on.
const givenUpNotes = (drive: DriveState | undefined): ReadonlyArray<ReportEntry> => givenUpEntries(drive).map(noteOf);

const gaveUpNotes = (before: DriveState | undefined, after: DriveState | undefined): ReadonlyArray<ReportEntry> => {
  const already = new Map(givenUpEntries(before));
  return givenUpEntries(after)
    .filter(([id, entry]) => !already.has(id) || already.get(id)?.asked !== entry.asked)
    .map(noteOf);
};

// A queue an earlier run left, under the day this run reaches back to. A later day than the one the
// queue was taken under drops what that day leaves out, and is recorded in its place: a return to
// the earlier day then reads the library whole, which brings back what was dropped.
const queueUnder = (held: DriveState, since: string | undefined): DriveState =>
  held.pending.length === 0 || !narrows(held.since, since) ? held : { ...held, since, pending: withinReach(held.pending, held.items, since) };

type Queued = { readonly state: SiteState; readonly unplaced: Pick<TriedReads, 'tried' | 'failed'> & { readonly gaveUp: ReadonlyArray<ReportEntry> } };

// A run that only finishes a queue reads nothing by id, and still names what is waiting to be placed.
const stillUnplaced = (ledger: Attempts | undefined): Queued['unplaced'] => {
  const waiting = Object.values(ledger ?? {}).filter((attempt) => !isGivenUp(attempt, UNREAD));
  return { tried: waiting.length, failed: waiting.map(({ name, reason }) => ({ path: name, reason })), gaveUp: [] };
};

// The queue goes on as it stands, with no question to Graph. One the day cut down is saved first, so
// a run stopped again resumes the shorter queue.
const resumeQueue = async (
  deps: SyncSiteDeps,
  input: SyncSiteInput,
  state: SiteState,
  statePath: string,
  queue: { readonly driveId: string; readonly held: DriveState; readonly known: DriveState }
): Promise<Result<Queued, StepError>> => {
  const unplaced = stillUnplaced(queue.known.unplaced);
  deps.logger.info('sync.resuming', { driveId: queue.driveId, pending: queue.known.pending.length });
  if (queue.known === queue.held) return ok({ state, unplaced });
  const next = withDrive(state, queue.driveId, queue.known);
  const saved = await save(deps, statePath, next, input.dryRun);
  return saved.ok ? ok({ state: next, unplaced }) : saved;
};

// Version 0.3.0 left a PDF that a password closes on the disk with no note, and recorded nothing for it.
// Such a PDF is told from one left out for its size by its file, which was never written then. It is
// read by id once more and queued, and has files on record from then on.
const withoutNote = async (deps: SyncSiteDeps, input: ResolvedInput, drive: DriveSummary, known: DriveState): Promise<ReadonlyArray<string>> => {
  const root = libraryRootOf(deps.kbRoot, input.segment, drive);
  const empty = Object.entries(known.items).filter(([id, entry]) => entry.outputs.length === 0 && extensionOf(entry.path) === 'pdf' && known.retry[id] === undefined);
  const found: string[] = [];
  for (const [id, entry] of empty) {
    const present = await deps.files.exists(`${root}/${safeRelPath(entry.path.split('/'))}`);
    if (present.ok && present.value) found.push(id);
  }
  return found;
};

// One that the source does not give now is looked for again by the next run.
const lockedPdfs = async (deps: SyncSiteDeps, input: ResolvedInput, drive: DriveSummary, known: DriveState): Promise<ReadonlyArray<DriveItem>> => {
  const found: DriveItem[] = [];
  for (const itemId of await withoutNote(deps, input, drive, known)) {
    const read = await deps.reader.item({ driveId: drive.id, itemId });
    if (!read.ok) deps.logger.warn('sync.reread-failed', { driveId: drive.id, itemId, cause: read.error.kind });
    else if (read.value.size <= input.maxBytes) found.push(read.value);
  }
  return found;
};

// The record of each of them with no version, so that the version it holds does not pass for settled.
const unsettled = (items: Manifest, again: ReadonlyArray<DriveItem>): Manifest => ({
  ...items,
  ...Object.fromEntries(again.map((item) => [item.id, { path: item.path, cTag: '', outputs: [] }])),
});

const logMoves = (deps: SyncSiteDeps, driveId: string, moves: ReadonlyArray<FolderMove>, followed: Followed): void => {
  if (moves.length > 0) deps.logger.info('sync.folders-moved', { driveId, folders: moves.length, documents: followed.found.length });
};

// What an older version left without its note or without a part of it, which this run converts one more time.
const onceMore = async (
  deps: SyncSiteDeps,
  input: ResolvedInput,
  drive: DriveSummary,
  known: DriveState,
  items: ReadonlyArray<DriveItem>
): Promise<Result<AskedAgain, DriveReaderError>> => {
  const locked = await lockedPdfs(deps, input, drive, known);
  const lacking = await lackingNotes(deps.files, known);
  const asked = await askAgain(deps, { driveId: drive.id, concurrency: input.concurrency, maxBytes: input.maxBytes, known, lacking, items });
  return asked.ok ? ok({ ...asked.value, again: [...locked, ...asked.value.again] }) : asked;
};

// The row first: a read by id that was refused for the last time is not named again.
const saveQueue = async (deps: SyncSiteDeps, input: ResolvedInput, statePath: string, queued: Queued): Promise<Result<Queued, StepError>> => {
  const recorded = await recordNotes(input, soFar(input, queued.unplaced));
  const saved = recorded.ok ? await save(deps, statePath, queued.state, input.dryRun) : recorded;
  return saved.ok ? ok(queued) : saved;
};

// A library whose older notes are not looked for yet: the texts that version 0.3.0 refused are tried in the same run.
const withTextsOwed = (known: DriveState): DriveState => (known.lacking === undefined ? { ...known, retry: textsAskedAgain(known.retry) } : known);

const queueWork = async (deps: SyncSiteDeps, input: ResolvedInput, drive: DriveSummary, state: SiteState, statePath: string): Promise<Result<Queued, StepError>> => {
  const held: DriveState = state.drives[drive.id] ?? { name: drive.name, pending: [], items: {}, retry: {} };
  const reached = queueUnder(held, input.since);
  if (reached.pending.length > 0) return resumeQueue(deps, input, state, statePath, { driveId: drive.id, held, known: reached });
  const known = withTextsOwed(reached);
  const swept = await sweepFor(deps, drive.id, known, input.since);
  if (!swept.ok) return refusedStep('enumerate', swept.error);
  deps.logger.info('sync.enumerated', { driveId: drive.id, items: swept.value.items.length, skipped: swept.value.skipped });
  const folders = sweptFolders(known.folders ?? {}, swept.value.items);
  const today = dayOfRun(deps.clock.nowIso());
  const followed = await followMoves(deps, { driveId: drive.id, concurrency: input.concurrency, today }, known, swept.value.items, folders.moves);
  if (!followed.ok) return refusedStep('enumerate', followed.error);
  logMoves(deps, drive.id, folders.moves, followed.value);
  const items = listedItems(known, swept.value, followed.value.found);
  const asked = await onceMore(deps, input, drive, known, items);
  if (!asked.ok) return refusedStep('enumerate', asked.error);
  const { again, refused, lacking } = asked.value;
  const listed = new Set(items.map((item) => item.id));
  const reads = triedReads(stillHeld(known, items), [], [...followed.value.refused, ...refused], today);
  const unplaced = { ...reads, gaveUp: gaveUpAttempts(known.unplaced, reads.retry) };
  const queued = {
    ...known,
    name: drive.name,
    deltaLink: swept.value.deltaLink,
    since: input.since,
    pending: buildWorklist([...items, ...again.filter((item) => !listed.has(item.id))], unsettled(known.items, again), known.retry, input.since, state.prunedBefore, today),
    retry: forgetSwept(known.retry, items),
    unplaced: reads.retry,
    lacking,
    folders: swept.value.complete || known.folders !== undefined ? folders.folders : undefined,
  };
  return saveQueue(deps, input, statePath, { state: withDrive(state, drive.id, queued), unplaced });
};

// A day earlier than the one the cursor was taken under: what the cursor passed over never comes back
// through it. A library filed before its folders were kept: the folders of the documents it holds were
// never reported, and only a whole read reports them. Either way the cursor is read out first all the
// same, so what was deleted or moved since the last run is still seen, then the library is read whole;
// a document already filed at the same version is left as it is.
const readsWhole = (known: DriveState, since: string | undefined): boolean =>
  known.deltaLink !== undefined && (widens(known.since, since) || (known.folders === undefined && Object.keys(known.items).length > 0));

// What a sweep found, and whether it listed the library whole: a read from the root that reached the
// cursor closing it. Such a read lists every document the library holds, so one recorded that it does
// not list was deleted at a time no delta told of. A read that stopped short, on a page Graph handed
// back twice, lists part of it, and what it did not reach is not gone for that.
type Listing = DriveSweep & { readonly complete: boolean };

const listing = (sweep: DriveSweep, fromRoot: boolean): Listing => ({ ...sweep, complete: fromRoot && sweep.deltaLink !== undefined });

// Graph answers 410 to a cursor whose sync state it no longer keeps, and asks for a read from the start,
// compared with what is held: the library is read whole, and what it does not list is gone.
const readAgain = async (deps: SyncSiteDeps, driveId: string): Promise<Result<Listing, DriveReaderError>> => {
  deps.logger.warn('sync.cursor-expired', { driveId });
  const whole = await sweepDrive(deps.reader, driveId, undefined);
  return whole.ok ? ok(listing(whole.value, true)) : whole;
};

// A whole read that stopped short hands back no cursor, and none is kept: the next run reads the
// library from the root again, which a cursor kept from the drain would hide for a wider day.
const sweepFor = async (deps: SyncSiteDeps, driveId: string, known: DriveState, since: string | undefined): Promise<Result<Listing, DriveReaderError>> => {
  const drained = await sweepDrive(deps.reader, driveId, known.deltaLink);
  if (!drained.ok) return expiredCursor(drained.error) ? readAgain(deps, driveId) : drained;
  if (!readsWhole(known, since)) return ok(listing(drained.value, known.deltaLink === undefined));
  const whole = await sweepDrive(deps.reader, driveId, undefined);
  if (!whole.ok) return whole;
  return ok({
    items: latestById([...drained.value.items, ...whole.value.items]),
    skipped: drained.value.skipped + whole.value.skipped,
    deltaLink: whole.value.deltaLink,
    complete: whole.value.deltaLink !== undefined,
  });
};

// What the run decides on: the sweep, the documents a moved folder took with it, and, after a read
// that listed the library whole, each recorded document it did not list, as one deleted. Graph can
// name one item twice in a delta, and says to use the last one: one decision for each document.
const listedItems = (known: DriveState, swept: Listing, followed: ReadonlyArray<DriveItem>): ReadonlyArray<DriveItem> => {
  const listed = latestById([...swept.items, ...followed]);
  return swept.complete ? [...listed, ...goneFromListing(listed, known.items, known.retry)] : listed;
};

// Where each document recorded, or waiting on a retry, was last known to be.
const recordedPaths = (known: DriveState): Readonly<Record<string, string>> => ({
  ...Object.fromEntries(Object.entries(known.retry).map(([id, entry]) => [id, entry.item.path])),
  ...Object.fromEntries(Object.entries(known.items).map(([id, entry]) => [id, entry.path])),
});

// The documents still to be placed: one the source reported, or no longer has, is decided from what it
// says now, and one the copy no longer records has nothing left to place.
const stillHeld = (known: DriveState, items: ReadonlyArray<DriveItem>): Attempts | undefined =>
  heldAttempts(
    forgetAttempts(
      known.unplaced,
      items.map((item) => item.id)
    ),
    new Set([...Object.keys(known.items), ...Object.keys(known.retry)])
  );

// The documents an earlier run could not place, due for another read and not reported by this sweep.
const dueUnplaced = (known: DriveState, swept: ReadonlyArray<DriveItem>, today: string): ReadonlyArray<string> =>
  Object.entries(stillHeld(known, swept) ?? {})
    .filter(([, attempt]) => !isLeftAlone(attempt, UNREAD, today))
    .map(([id]) => id);

type Followed = { readonly found: ReadonlyArray<DriveItem>; readonly refused: ReadonlyArray<Unread> };

// Whether a refusal ends the library here, before its cursor moves: the next run then reads the same
// changes and looks again. For a document an earlier run could not place, the cursor moved long ago.
const endsLibrary = (error: DriveReaderError, waited: boolean): boolean => error.kind === 'auth' || (!waited && error.kind !== 'permanent');

// One document read by id. The one try a day of a document out of tries is shared with all such items of
// the run, so a busy service ends them; one that was not asked for stays as it was.
const readPlace = async (deps: SyncSiteDeps, driveId: string, known: DriveState, itemId: string): Promise<Result<DriveItem, DriveReaderError> | undefined> =>
  tried(
    deps.lastTries,
    isGivenUp(known.unplaced?.[itemId], UNREAD),
    async () => deps.reader.item({ driveId, itemId }),
    (answer) => !answer.ok && isBusyKind(answer.error.kind)
  );

const lastPath = (known: DriveState, paths: Readonly<Record<string, string>>, itemId: string): string => known.unplaced?.[itemId]?.name ?? paths[itemId] ?? itemId;

// The documents a moved folder took with it: Graph reports the folder alone, so each document recorded
// under the path it left is read again by id, a few at a time. One Graph answers 404 for is gone.
// Another refusal that will not pass, or an answer that cannot be read, says nothing of where the
// document is: it stays where it is recorded, named as failed under the path it has now, and the next
// runs read it again.
const followMoves = async (
  deps: SyncSiteDeps,
  where: { readonly driveId: string; readonly concurrency: number; readonly today: string },
  known: DriveState,
  swept: ReadonlyArray<DriveItem>,
  moves: ReadonlyArray<FolderMove>
): Promise<Result<Followed, DriveReaderError>> => {
  const paths = recordedPaths(known);
  const waited = new Set(dueUnplaced(known, swept, where.today));
  const ids = [...new Set([...underMoved(paths, swept, moves), ...waited])];
  const found: DriveItem[] = [];
  const refused: Unread[] = [];
  for (let at = 0; at < ids.length; at += where.concurrency) {
    const read = await Promise.all(ids.slice(at, at + where.concurrency).map(async (itemId) => ({ itemId, outcome: await readPlace(deps, where.driveId, known, itemId) })));
    for (const { itemId, outcome } of read) {
      if (outcome === undefined) continue;
      if (outcome.ok) found.push(outcome.value);
      else if (notFound(outcome.error)) found.push(goneItem(itemId));
      else if (endsLibrary(outcome.error, waited.has(itemId))) return outcome;
      else {
        deps.logger.warn('sync.reread-failed', { driveId: where.driveId, itemId, cause: outcome.error.kind });
        refused.push({ id: itemId, name: movedPath(lastPath(known, paths, itemId), moves), reason: `${outcome.error.kind}: ${outcome.error.message}` });
      }
    }
  }
  return ok({ found, refused });
};

// What the moving counter names for each item: the path it sits at, or the id of one being archived.
const labelOf = (work: WorkItem): string => (work.kind === 'archive' ? work.itemId : work.item.path);

// A library the state names no more: nothing is queued for it, and nothing is recorded.
const EMPTY_DRIVE: DriveState = { name: '', pending: [], items: {}, retry: {} };

type Queue = { readonly drive: DriveSummary; readonly statePath: string; readonly kept: (now: DriveState) => void };

const processQueue = async (deps: SyncSiteDeps, input: ResolvedInput, { drive, statePath, kept }: Queue, state: SiteState): Promise<Result<DriveOutcome, StepError>> => {
  let current = state;
  let summary = EMPTY;
  let notes = NO_NOTES;
  // Named for the source rather than the verb: `all` works through twenty-odd sites in one run, and
  // a path alone never says which of them a file came from.
  const queue = current.drives[drive.id]?.pending ?? [];
  let unsaved: Result<never, StepError> | undefined;
  deps.progress.start(queue.length, `${input.site.name} / ${drive.name}`);
  // A document leaves the queue when it ends, and the state is saved then: a run stopped part way
  // converts again only the documents that were in progress.
  await inPool(
    queue,
    input.concurrency,
    async (work) => {
      deps.progress.begin(labelOf(work));
      const outcome = await applyWork(deps, input, drive, current.drives[drive.id] ?? EMPTY_DRIVE, work);
      deps.progress.step(labelOf(work));
      return outcome;
    },
    async (work, done) => {
      const held = current.drives[drive.id] ?? EMPTY_DRIVE;
      // The row lands before the state that stops the next run from giving it again.
      const next = { ...done.update(held), pending: held.pending.filter((queued) => queued !== work) };
      const reported = mergeNotes([input.reported ?? NO_NOTES, notes, done.notes ?? {}].reduce<RunNotes>(mergeNotes, NO_NOTES), {
        gaveUp: gaveUpNotes(state.drives[drive.id], next),
      });
      const recorded = await recordNotes(input, reported, done.rows);
      if (!recorded.ok) {
        unsaved = recorded;
        return false;
      }
      const advanced = withDrive(current, drive.id, next);
      const saved = done.left === true ? ok(undefined) : await save(deps, statePath, advanced, input.dryRun);
      if (!saved.ok) {
        unsaved = saved;
        return false;
      }
      current = advanced;
      kept(next);
      summary = add(summary, done.counted);
      notes = mergeNotes(notes, done.notes ?? {});
      return true;
    }
  );
  deps.progress.done();
  return unsaved ?? ok({ state: current, summary, notes });
};

// The same three lists the reports draw, named in the domain so both reports share the shape.
export type RunNotes = ReportNotes;

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

const mergeNotes = (left: RunNotes, right: Partial<RunNotes>): RunNotes => {
  const gaveUp = [...(left.gaveUp ?? []), ...(right.gaveUp ?? [])];
  return {
    skipped: [...left.skipped, ...(right.skipped ?? [])],
    failed: [...left.failed, ...(right.failed ?? [])],
    givenUp: [...left.givenUp, ...(right.givenUp ?? [])],
    ...(gaveUp.length === 0 ? {} : { gaveUp }),
    archived: [...left.archived, ...(right.archived ?? [])],
  };
};

// The IO (converting, moving, archiving) happens now; the manifest change it implies comes back as a
// function so a whole window's updates fold onto the manifest in order, after the parallel IO.
type WorkOutcome = {
  readonly update: (drive: DriveState) => DriveState;
  readonly counted: Partial<RunSummary>;
  readonly notes?: Partial<RunNotes>;
  readonly rows?: ReadonlyArray<Change>;
  // Microsoft was busy or did not answer.
  readonly busy?: boolean;
  // Not asked for in this run: nothing changed, so nothing is saved for it.
  readonly left?: true;
};

const NOT_ASKED: WorkOutcome = { update: (manifest) => manifest, counted: {}, left: true };

const itemOf = (deps: SyncSiteDeps, input: ResolvedInput, itemId: string): ItemOf => ({ sourceKind: 'site', source: input.site.name, key: itemId, kbRoot: deps.kbRoot });

// Where a file a set put aside went under the archive.
const movedTo = (aside: SetAside, path: string): string | undefined => aside.moved.find((move) => move.from === path)?.to;

// A move a run of an earlier version queued carries its item, so it is converted at its new place
// like any other renamed document.
const applyWork = async (deps: SyncSiteDeps, input: ResolvedInput, drive: DriveSummary, driveState: DriveState, work: WorkItem): Promise<WorkOutcome> => {
  if (work.kind === 'archive') return archiveOutputs(deps, input, drive, driveState, work.itemId, work.outputs);
  const known = driveState.retry[work.item.id];
  const isLast = known !== undefined && givenUp(known) && sameVersion(known.item, work.item);
  const done = await tried(
    deps.lastTries,
    isLast,
    async () => convertOne(deps, input, drive, driveState, work.item),
    (outcome) => outcome.busy === true
  );
  return done ?? NOT_ASKED;
};

// A document converted again, after an edit or a move, has the version before it set aside first,
// under the day of the run: the knowledge base keeps its old versions without any help from git, and
// a move leaves nothing at the place the document left. A conversion that fails puts that version
// back, and it stays the current one.
const setAsideBefore = async (deps: SyncSiteDeps, held: ReadonlyArray<string>): Promise<SetAside> => {
  const aside = await setAside(deps, held);
  for (const missed of aside.failed) deps.logger.warn('supersede.failed', { path: missed.path, cause: missed.error.kind });
  return aside;
};

const NOTHING_ASIDE: SetAside = { moved: [], failed: [] };

// A document converted again at the version already recorded, to bring back a part that would not
// read, writes over its own files: a copy of the same version under the archive for each try would
// keep nothing worth keeping. What such a conversion no longer writes goes aside after it, so no file
// stays behind without a record.
const atRecordedVersion = (driveState: DriveState, item: DriveItem): boolean => {
  const held = driveState.items[item.id];
  return held !== undefined && sameVersion(item, { cTag: held.cTag, lastModified: held.modified }) && held.path === item.path;
};

const leftBehind = (driveState: DriveState, itemId: string, outputs: ReadonlyArray<string>): ReadonlyArray<string> =>
  ownOutputs(driveState, itemId).filter((output) => !outputs.includes(output));

// An edit whose version before would not move aside, a file held open most often, would write over
// it, and the version would be lost. The conversion waits for a run that can move it, three runs in
// all, and the files on disk stay the current ones.
const waiting = async (deps: SyncSiteDeps, driveState: DriveState, item: DriveItem, aside: SetAside, reason: string): Promise<WorkOutcome> => {
  for (const missed of await putBack(deps, aside)) deps.logger.warn('restore.failed', { path: missed.path, cause: missed.error.kind });
  const entry = nextFailure(driveState.retry[item.id], item, reason, dayOfRun(deps.clock.nowIso()));
  return { update: (manifest) => rememberFailure(manifest, entry), counted: { failed: 1 }, notes: givenUp(entry) ? {} : { failed: [{ path: item.path, reason }] } };
};

// What a conversion needs before it starts: the version before set aside, unless the same version is
// written again, and the reason to wait when a file of it would not move and the conversion would
// write over it. A document left out for its kind or its size writes nothing, so nothing stops it.
type Ready = { readonly again: boolean; readonly aside: SetAside; readonly held?: string };

const ready = async (deps: SyncSiteDeps, input: ResolvedInput, driveState: DriveState, item: DriveItem): Promise<Ready> => {
  const again = atRecordedVersion(driveState, item);
  const aside = again ? NOTHING_ASIDE : await setAsideBefore(deps, ownOutputs(driveState, item.id));
  // Letter case aside, as Windows and macOS read a path: a rename in case alone writes over the same file.
  const inPlace = sameIgnoringCase(driveState.items[item.id]?.path ?? '', item.path) && planFile({ name: item.name, size: item.size }, input.maxBytes).kind !== 'skip';
  return { again, aside, held: inPlace ? await heldInPlace(deps, aside) : undefined };
};

const convertOne = async (deps: SyncSiteDeps, input: ResolvedInput, drive: DriveSummary, driveState: DriveState, item: DriveItem): Promise<WorkOutcome> => {
  const { again, aside, held } = await ready(deps, input, driveState, item);
  if (held !== undefined) return waiting(deps, driveState, item, aside, held);
  const outcome = await deps.convertFile({
    item,
    driveId: drive.id,
    libraryRoot: libraryRootOf(deps.kbRoot, input.segment, drive),
    site: input.site.name,
    library: drive.name,
    maxBytes: input.maxBytes,
  });
  if (outcome.kind === 'failed') {
    deps.logger.warn('convert.failed', { itemId: item.id, reason: causeKind(outcome.reason) });
    for (const missed of await putBack(deps, aside)) deps.logger.warn('restore.failed', { path: missed.path, cause: missed.error.kind });
    const entry = nextFailure(driveState.retry[item.id], item, outcome.reason, dayOfRun(deps.clock.nowIso()));
    // The ledger's own list names an item that has run out of tries, so reporting it here as well
    // would print it twice under headings promising opposite things.
    const notes = givenUp(entry) ? {} : { failed: [{ path: item.path, reason: outcome.reason }] };
    return { update: (manifest) => rememberFailure(manifest, entry), counted: { failed: 1 }, notes, busy: isBusy(outcome.reason) };
  }
  const outputs = outcome.kind === 'converted' ? outcome.outputs : [];
  const moved = again ? await setAsideBefore(deps, leftBehind(driveState, item.id, outputs)) : aside;
  // Settled: a file of the version before that would not move is no longer the document's.
  await letGo(deps, moved);
  // A conversion, and a decision to leave the file alone, both settle what an earlier failure was
  // waiting on: the ledger entry goes with them.
  const recorded = { path: item.path, cTag: item.cTag, outputs, modified: item.lastModified, modifiedBy: item.modifiedBy };
  const row = fileChange({ item: itemOf(deps, input, item.id), file: item, before: driveState.items[item.id], outputs, archived: (path) => movedTo(moved, path), own: input.own });
  const rows = row === undefined ? [] : [row];
  const update = (manifest: DriveState): DriveState => forgetFailure(recordItem(manifest, item.id, recorded), item.id);
  if (outcome.kind === 'converted')
    return { ...(outcome.lost === undefined ? landed(update, leftOut(deps, item, outcome, moved)) : partly(deps, driveState, item, recorded, outcome.lost)), rows };
  return {
    update,
    counted: { skipped: 1 },
    notes: { skipped: [{ path: item.path, reason: withEarlier(deps.kbRoot, skipReason(outcome.reason, input.maxBytes, item.name), moved) }] },
  };
};

// What the report says of a document that landed and was not read whole: the files an archive kept back, a
// sheet too large for a note, a damaged PDF, or one that a password closes now, whose earlier version could be read.
const leftOut = (deps: SyncSiteDeps, item: DriveItem, outcome: Extract<ConvertOutcome, { readonly kind: 'converted' }>, moved: SetAside): ReadonlyArray<ReportEntry> => {
  if (outcome.unread === undefined || (outcome.unread === 'protected' && moved.moved.length === 0)) return partEntries(item.path, outcome);
  return [{ path: item.path, reason: withEarlier(deps.kbRoot, unreadReason(outcome.unread), moved) }];
};

// Counted as left out as well when the report names it, and not tried again, since no run would read more.
const landed = (update: (manifest: DriveState) => DriveState, left: ReadonlyArray<ReportEntry>): WorkOutcome =>
  left.length === 0 ? { update, counted: { converted: 1 } } : { update, counted: { converted: 1, skipped: 1 }, notes: { skipped: left } };

// A document that landed without a part of it, its pictures or its slides: recorded at what it wrote,
// counted as failed as well, and tried again on the next run for the rest, three times in all, as one
// that failed is.
const partly = (deps: SyncSiteDeps, driveState: DriveState, item: DriveItem, recorded: ManifestEntry, lost: string): WorkOutcome => {
  const entry = nextFailure(driveState.retry[item.id], item, lost, dayOfRun(deps.clock.nowIso()));
  return {
    update: (manifest) => rememberFailure(recordItem(manifest, item.id, recorded), entry),
    counted: { converted: 1, failed: 1 },
    notes: givenUp(entry) ? {} : { failed: [{ path: item.path, reason: lost }] },
    busy: isBusy(lost),
  };
};

const archiveOutputs = async (
  deps: SyncSiteDeps,
  input: ResolvedInput,
  drive: DriveSummary,
  driveState: DriveState,
  itemId: string,
  outputs: ReadonlyArray<string>
): Promise<WorkOutcome> => {
  const aside = await setAside(deps, outputs);
  await letGo(deps, aside);
  for (const missed of aside.failed) deps.logger.warn('archive.failed', { itemId, cause: missed.error.kind });
  const known = driveState.items[itemId];
  const row = fileGone(itemOf(deps, input, itemId), outputs, (path) => movedTo(aside, path));
  return {
    update: (manifest) => forgetItem(manifest, itemId),
    counted: { archived: 1 },
    notes: { archived: [{ path: known?.path ?? itemId, reason: 'no longer at the source' }] },
    rows: row === undefined ? [] : [row],
  };
};
