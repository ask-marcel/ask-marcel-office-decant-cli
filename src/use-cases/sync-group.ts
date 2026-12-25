import type { LinkAddress } from '../domain/refused-link.ts';
import {
  GROUP_STATE_VERSION,
  emptyGroupState,
  groupRootName,
  parseGroupState,
  serializeGroupState,
  watermarkOf,
  withGroupRetry,
  withGroupThread,
  withoutGroupRetry,
  unlistedThreads,
  withoutGroupThread,
} from '../domain/group-state.ts';
import { PICTURES_BROUGHT } from '../domain/brought-pictures.ts';
import { NOTHING_TO_MEND } from '../domain/mended-notes.ts';
import type { GroupState } from '../domain/group-state.ts';
import { threadRef } from '../domain/group-thread.ts';
import type { GroupThread } from '../domain/group-thread.ts';
import type { Change } from '../domain/change-row.ts';
import { relativeTo } from '../domain/index-page.ts';
import { threadChanges, threadRemoved } from '../domain/mail-changes.ts';
import type { ThreadSource } from '../domain/mail-changes.ts';
import { abandonedNow, failedThread, filesOf, filesOfThread, isOwed, olderForm, outOfTries, owedFile, spentFiles, storesWithout, threadsLeft } from '../domain/mail-state.ts';
import { withGaveUp } from '../domain/report.ts';
import type { AttachmentRecord, LinkedRecord, RetryRecord, ThreadRecord } from '../domain/mail-state.ts';
import { dayOfRun, lastTriesLast } from '../domain/retry-policy.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { sourceLabel } from '../domain/sync-state.ts';
import { threadIdOf } from '../domain/thread-id.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { isBefore, widens } from '../domain/sync-window.ts';
import { prunedAway, reachingBack } from '../domain/prune-mark.ts';
import { saveStateWith } from './paced-states.ts';
import type { SaveState } from './paced-states.ts';
import type { GroupReader, GroupSummary } from './ports/group-reader.ts';
import { heldOwnAddresses } from './own-addresses.ts';
import type { Clock } from './ports/clock.ts';
import { inOrder, inPool } from './in-pool.ts';
import { tried } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { Progress } from './ports/progress.ts';
import { recordAll, recordRows } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';
import type { Repairs } from './repairs.ts';
import { markAfter } from '../domain/repair-mark.ts';
import { refusedStep } from './refused-step.ts';
import type { StepError } from './ports/step-error.ts';
import { busyThread } from './render-thread.ts';
import type { RenderThread, RenderedThread } from './render-thread.ts';
import { folderFor, threadFoldersOn, writtenBefore } from './thread-folders.ts';
import type { FoldersOnDisk } from './thread-folders.ts';
import type { WriteDown } from './put-aside.ts';
import { NOT_MOVED, NO_LONGER_LISTED, NO_MESSAGE_LEFT, threadAside, writtenAgain } from './thread-aside.ts';
import type { RunNotes, RunSummary, SourceRun } from './sync-site.ts';
import { writeReport } from './sync-site.ts';
import { askRefusedLinks, linkingThreads } from './refused-links.ts';
import type { RefusedLinks, RefusedLinksDeps } from './refused-links.ts';

// The kind of this source, in the run it answers with and in its dry run.
const KIND = 'group' as const;

export const GROUP_STATE_FILE = '.sync-state.json';

export type SyncGroupDeps = {
  // How the state is saved after each item. Absent, it is written each time.
  readonly saveState?: SaveState;
  // How the one try a day of an item out of tries is made. Absent, it is made like any other.
  readonly lastTries?: LastTries;
  readonly reader: GroupReader;
  readonly files: Files;
  // Built per group rather than once, because the renderer is given the folder it writes into when
  // it is constructed, and every group writes into its own.
  readonly renderThreadFor: (root: string, name: string) => RenderThread;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly progress: Progress;
  readonly kbRoot: string;
  // Where the files of a thread put aside whole that would not move are written down, once its note
  // has, so a later run moves them. Absent, such a file is only logged.
  readonly writeDown?: WriteDown;
  // What asks again for the linked files that the source refused. Absent, none is.
  readonly refusedLinks?: RefusedLinksDeps;
  // Which notes a one-time repair writes again, and which texts of them are safe. Absent, none.
  readonly repairs?: Repairs;
};

export type SyncGroupInput = RunFiles & {
  readonly group: GroupSummary;
  readonly maxBytes: number;
  readonly dryRun: boolean;
  readonly concurrency: number;
  // Only threads last written to on or after this day are filed; absent, every thread is.
  readonly since?: string;
};

export type SyncGroup = (input: SyncGroupInput) => Promise<Result<SourceRun, StepError>>;

const EMPTY: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

const failed = (step: string, cause: string, message: string): Result<never, StepError> => ({ ok: false, error: { step, cause, message } });

export const groupRoot = (kbRoot: string, name: string): string => `${kbRoot}/${groupRootName(name)}`;

const loadState = async (deps: SyncGroupDeps, path: string, group: GroupSummary): Promise<GroupState> => {
  const text = await deps.files.readText(path);
  if (!text.ok) return { ...emptyGroupState(group.id, group.name), ...PICTURES_BROUGHT, ...NOTHING_TO_MEND };
  const parsed = parseJson(text.value);
  if (!parsed.ok) return { ...emptyGroupState(group.id, group.name), ...PICTURES_BROUGHT, ...NOTHING_TO_MEND };
  const state = parseGroupState(parsed.value);
  if (state.ok) return state.value;
  // A state this code cannot read is left where it is and started over in memory, never written
  // back over: the documents on disk are the valuable half, and a run that cannot read its own
  // notes should re-file them rather than delete what it cannot account for.
  deps.logger.warn('group-state.unreadable', { group: group.id, cause: state.error.message });
  return { ...emptyGroupState(group.id, group.name), ...PICTURES_BROUGHT, ...NOTHING_TO_MEND };
};

// Newest first is how Graph answers, so everything above the watermark is what this run has not
// filed. Rendered oldest first, so a stopped run leaves a prefix of the history rather than a
// scattering of it, and the next run picks up where the dates say it should.
//
// What an earlier run could not write comes back alongside, whatever its date. It has to: a thread
// that failed recorded nothing, so the watermark climbed past it on the strength of a newer thread
// that did land, and no reading of the dates alone would ever reach it again. The listing is whole
// every run, there being no cursor, so the thread itself is already in hand.
//
// A day moved earlier than the one the threads were filed under reaches below the watermark, which
// no reading of the dates would: every thread in reach that was neither filed nor given up on.
//
// A thread whose note an older ask-marcel-office-sync wrote comes back too, one time.
const freshThreads = (
  threads: ReadonlyArray<GroupThread>,
  state: GroupState,
  since: string | undefined,
  today: string,
  opened: ReadonlyArray<string>
): ReadonlyArray<GroupThread> => {
  const watermark = watermarkOf(state);
  const widened = widens(state.since, since);
  const inReach = (thread: GroupThread): boolean => !isBefore(thread.lastDelivered, since) && (thread.lastDelivered > watermark || (widened && unfiled(state, thread.id)));
  const fresh = [
    ...threads.filter(
      (thread) =>
        opened.includes(thread.id) ||
        stillOwed(state.retry[thread.id], today) ||
        olderNote(state, thread.id) ||
        (inReach(thread) && !prunedBefore(state, thread) && !triedAlready(state.retry[thread.id], thread, today))
    ),
  ].reverse();
  return lastTriesLast(fresh, (thread) => state.retry[thread.id]?.asked);
};

// A note an older ask-marcel-office-sync wrote is written again one time, whatever its date, as the mailbox does. A
// thread out of tries stays given up.
const olderNote = (state: GroupState, threadId: string): boolean => {
  const record = state.threads[threadId];
  return record !== undefined && olderForm(record) && !outOfTries(state.retry[threadId]);
};

// A thread that a prune deleted, with no post since: the whole listing comes at each run, and with no
// thread left in the state the watermark is empty, so without this the pruned threads come back.
const prunedBefore = (state: GroupState, thread: GroupThread): boolean => state.threads[thread.id] === undefined && prunedAway(state.prunedBefore, thread.lastDelivered, false);

const unfiled = (state: GroupState, threadId: string): boolean => state.threads[threadId] === undefined && state.retry[threadId] === undefined;

// Out of tries and asked for today, with no post since. A thread that was never filed can stay above the
// watermark for good, so its date alone would have it asked for on every run.
const triedAlready = (record: RetryRecord | undefined, thread: GroupThread, today: string): boolean =>
  record !== undefined && !isOwed(record, today) && record.newest === thread.lastDelivered;

const stillOwed = (record: RetryRecord | undefined, today: string): boolean => record !== undefined && isOwed(record, today);

// The renderer hands back the stored records it used or added, so folding a rendered thread in is the
// record, and those records merged by key over the stores the state holds.
const recordThread = (
  state: GroupState,
  threadId: string,
  thread: { readonly record: ThreadRecord; readonly linked: Readonly<Record<string, LinkedRecord>>; readonly attachments: Readonly<Record<string, AttachmentRecord>> }
): GroupState => ({
  ...withGroupThread(state, threadId, thread.record),
  linked: { ...state.linked, ...thread.linked },
  attachments: { ...state.attachments, ...thread.attachments },
});

type Rendered = {
  readonly apply: (state: GroupState) => GroupState;
  readonly counted: Partial<RunSummary>;
  readonly notes: Partial<RunNotes>;
  readonly changes?: ReadonlyArray<Change>;
  // Not asked for in this run: nothing changed, so nothing is saved for it.
  readonly left?: true;
  // Set when the thread was written: the linked files the source refused.
  readonly refusedLinks?: ReadonlyArray<LinkAddress>;
};

const NOT_ASKED: Rendered = { apply: (carried) => carried, counted: {}, notes: {}, left: true };

// Where the group's own folder is, the thread folders already on disk under it, and the renderer that
// writes into it: one for the run, since it holds the pictures the run converts, so threads written
// side by side convert a new picture once. Also the source its rows name, and the addresses that are
// yours, which tell your posts from the posts of others.
type GroupPlace = {
  readonly root: string;
  readonly onDisk: FoldersOnDisk;
  readonly render: RenderThread;
  readonly source: ThreadSource;
  readonly own: ReadonlyArray<string>;
};

const renderOne = async (deps: SyncGroupDeps, input: SyncGroupInput, state: GroupState, place: GroupPlace, thread: GroupThread): Promise<Rendered> => {
  const threadId = threadIdOf(thread.id);
  const render = async (): ReturnType<RenderThread> =>
    place.render({
      threadId,
      label: thread.topic,
      conversationIds: [threadRef(input.group.id, thread.id)],
      root: thread.id,
      folder: folderFor(state.threads[thread.id], place.onDisk, threadId),
      ...writtenBefore(state.threads[thread.id]),
      maxBytes: input.maxBytes,
      linked: state.linked,
      attachments: state.attachments,
    });
  const rendered = await tried(deps.lastTries, outOfTries(state.retry[thread.id]), render, busyThread);
  if (rendered === undefined) return NOT_ASKED;
  if (!rendered.ok) {
    deps.logger.warn('group-thread.failed', { thread: thread.id, cause: rendered.error.kind });
    const failure = failedThread(state.retry[thread.id], rendered.error.message, dayOfRun(deps.clock.nowIso()));
    const record: RetryRecord = outOfTries(failure) ? { ...failure, newest: thread.lastDelivered } : failure;
    // The ledger's own list names a thread that has run out of tries, so reporting it here as well
    // would print it twice under headings promising opposite things.
    const notes = outOfTries(record) ? {} : { failed: [{ path: `thread ${thread.topic}`, reason: rendered.error.message }] };
    return { apply: (carried) => withGroupRetry(carried, thread.id, record), counted: { failed: 1 }, notes };
  }
  if (rendered.value.kind === 'empty') return emptied(deps, state, place, thread.id, NO_MESSAGE_LEFT);
  // What the write before held and this one did not write again, put aside as the mailbox does.
  const done = await writtenAgain(deps, { root: place.root, threadId }, state.threads[thread.id], rendered.value.thread, (written) =>
    owing(deps, state, place.root, thread.id, written)
  );
  return {
    ...done,
    changes: threadChanges(place.source, threadId, state.threads[thread.id], rendered.value.thread.record, place.own),
    refusedLinks: rendered.value.thread.refusedLinks ?? [],
  };
};

// A thread written before and holding no post now, or gone from the group, goes under the archive
// whole and leaves the state. One never written left nothing to put aside.
const emptied = async (deps: SyncGroupDeps, state: GroupState, place: GroupPlace, threadId: string, reason: string): Promise<Rendered> => {
  const known = state.threads[threadId];
  if (known === undefined) return { apply: (carried) => withoutGroupRetry(carried, threadId), counted: { skipped: 1 }, notes: {} };
  const aside = await threadAside(deps, place.root, threadIdOf(threadId), known, reason);
  if (!aside.moved) return stuckAside(deps, state, threadId, known.file, aside.reason);
  const apply = (carried: GroupState): GroupState => {
    const gone = withoutGroupThread(carried, threadId);
    return { ...gone, ...storesWithout(gone, filesOf(known)) };
  };
  const change = threadRemoved(place.source, threadIdOf(threadId), known, aside.to === undefined ? undefined : relativeTo(deps.kbRoot, aside.to));
  return { apply, counted: { archived: 1 }, notes: { archived: [aside.entry] }, changes: [change] };
};

// A thread whose note would not move keeps its record and is tried again on the next run, three times
// in all, the way a thread that could not be written is.
const stuckAside = (deps: SyncGroupDeps, state: GroupState, threadId: string, file: string, reason: string): Rendered => {
  const record = failedThread(state.retry[threadId], reason, dayOfRun(deps.clock.nowIso()));
  const notes = outOfTries(record) ? {} : { failed: [{ path: file, reason }] };
  return { apply: (carried) => withGroupRetry(carried, threadId, record), counted: { failed: 1 }, notes };
};

// The thread landed; one of the files it carried did not. The whole thread is written again next run
// to fetch that one file, exactly as the mailbox does, because nothing narrower can be asked for.
// At the cap the record goes and the files are named once as files: the thread is on disk with a
// card in its own folder saying what happened, which is not true of a thread that never rendered.
const owing = (deps: SyncGroupDeps, state: GroupState, root: string, threadId: string, done: RenderedThread): Rendered => {
  const counted = { converted: 1, skipped: done.filesSkipped.length, failed: done.filesFailed.length };
  // The file this thread is still worth coming back for, or nothing: either it carried none, or it has
  // run out of tries on files that no later try can bring.
  const owed = owedFile(state.retry[threadId], done.filesFailed, dayOfRun(deps.clock.nowIso()), state.threads[threadId]?.spent);
  const spent = spentFiles(state.threads[threadId]?.spent, done.filesFailed, owed);
  const apply = (carried: GroupState): GroupState => {
    const recorded = recordThread(carried, threadId, {
      ...done,
      record: { ...done.record, ...spent, ...(owed === undefined ? {} : markAfter(filesOfThread(root, done.record), deps.repairs)) },
    });
    if (owed === undefined) return withoutGroupRetry(recorded, threadId);
    return withGroupRetry(recorded, threadId, owed);
  };
  const failed = owed === undefined || outOfTries(owed) ? { givenUp: done.filesFailed } : { failed: done.filesFailed };
  return { apply, counted, notes: { skipped: done.filesSkipped, ...failed } };
};

const save = async (deps: SyncGroupDeps, path: string, state: GroupState): Promise<Result<undefined, StepError>> => {
  const written = await saveStateWith(deps, path, () => serializeGroupState({ ...state, lastRun: deps.clock.nowIso() }));
  return written.ok ? ok(undefined) : failed('saveState', written.error.kind, written.error.message);
};

const counted = (summary: RunSummary, results: ReadonlyArray<Rendered>): RunSummary =>
  results.reduce(
    (carried, done) => ({
      ...carried,
      converted: carried.converted + (done.counted.converted ?? 0),
      archived: carried.archived + (done.counted.archived ?? 0),
      skipped: carried.skipped + (done.counted.skipped ?? 0),
      failed: carried.failed + (done.counted.failed ?? 0),
    }),
    summary
  );

const noted = (notes: RunNotes, results: ReadonlyArray<Rendered>): RunNotes =>
  results.reduce(
    (carried, done) => ({
      skipped: [...carried.skipped, ...(done.notes.skipped ?? [])],
      failed: [...carried.failed, ...(done.notes.failed ?? [])],
      givenUp: [...carried.givenUp, ...(done.notes.givenUp ?? [])],
      archived: [...carried.archived, ...(done.notes.archived ?? [])],
    }),
    notes
  );

// Named by topic where the listing still has one, since a report is read by a person and a Graph
// thread id tells them nothing. A thread the group has since dropped keeps its id, which is all
// there is left to call it.
const named = (entries: ReadonlyArray<{ readonly threadId: string; readonly reason: string }>, listing: ReadonlyArray<GroupThread>): RunNotes['givenUp'] =>
  entries.map((entry) => ({
    path: `thread ${listing.find((thread) => thread.id === entry.threadId)?.topic ?? entry.threadId}`,
    reason: entry.reason,
  }));

// Added to, never replacing: a run reports the files a rendered thread has stopped owing as well
// as the threads the ledger still holds, and the two lists are filled from different places. The
// files stopped owing in this run, and a thread joins the list in the run that gave up on it: those
// two are what the group's own report names.
const abandonedNotes = (notes: RunNotes, before: GroupState, after: GroupState, listing: ReadonlyArray<GroupThread>): RunNotes => {
  const abandoned = threadsLeft(after.retry, notes.givenUp);
  const gaveUp = named(abandonedNow(before.retry, after.retry, notes.givenUp), listing);
  return withGaveUp({ ...notes, givenUp: [...notes.givenUp, ...named(abandoned, listing)] }, [...notes.givenUp, ...gaveUp]);
};

const labelOf = (input: SyncGroupInput): string => sourceLabel({ name: input.group.name, kind: 'group' });

// The addresses you send from, read once a run. A failed read gives those the mailbox of the copy holds;
// without any, a row does not tell who wrote a new post, and the run goes on.
const ownAddresses = async (deps: SyncGroupDeps): Promise<ReadonlyArray<string>> => {
  const own = await deps.reader.ownAddresses();
  if (own.ok) return own.value;
  deps.logger.warn('group.owner-unread', { cause: own.error.kind });
  return heldOwnAddresses(deps.files, deps.kbRoot);
};

const placeOf = async (deps: SyncGroupDeps, input: SyncGroupInput, root: string): Promise<GroupPlace> => ({
  root,
  onDisk: await threadFoldersOn(deps.files, root),
  render: deps.renderThreadFor(root, input.group.name),
  source: { sourceKind: 'group', source: labelOf(input), root: groupRootName(input.group.name), folders: false, fields: { groupId: input.group.id } },
  own: await ownAddresses(deps),
});

// A thread whose note would not move aside, out of tries.
const stuckFor = (record: RetryRecord | undefined, today: string): boolean => record !== undefined && !isOwed(record, today) && record.reason.startsWith(NOT_MOVED);

// The threads on record that the group no longer lists, each put aside whole. An empty listing while
// threads are on record moves nothing: it is most often a fault, and taken at its word it would move
// the whole inbox aside.
const unlisted = async (
  deps: SyncGroupDeps,
  input: SyncGroupInput,
  state: GroupState,
  place: GroupPlace,
  listing: ReadonlyArray<GroupThread>
): Promise<ReadonlyArray<Rendered>> => {
  // A thread whose note would not move three times is left where it is, named as given up. One out of
  // tries because it could not be written goes all the same: putting it aside needs no write.
  const gone = unlistedThreads(
    state,
    listing.map((thread) => thread.id)
  ).filter((threadId) => !stuckFor(state.retry[threadId], dayOfRun(deps.clock.nowIso())));
  if (gone.length > 0 && listing.length === 0) {
    deps.logger.warn('group.listing-empty', { group: input.group.id, threads: gone.length });
    return [];
  }
  const results: Rendered[] = [];
  for (const threadId of gone) results.push(await emptied(deps, state, place, threadId, NO_LONGER_LISTED));
  return results;
};

const render = async (
  deps: SyncGroupDeps,
  input: SyncGroupInput,
  state: GroupState,
  root: string,
  threads: ReadonlyArray<GroupThread>,
  listing: ReadonlyArray<GroupThread>,
  refusedLinks: RefusedLinks
): Promise<Result<SourceRun, StepError>> => {
  let current = state;
  let summary = EMPTY;
  let notes = NO_NOTES;
  const place = await placeOf(deps, input, root);
  const gone = await unlisted(deps, input, current, place, listing);
  // The rows of the threads gone first: the saves below hold them out of the state.
  const goneRows = await recordRows(
    input.recordChanges,
    gone.flatMap((done) => done.changes ?? [])
  );
  if (!goneRows.ok) return err(goneRows.error);
  current = gone.reduce((carried, done) => done.apply(carried), current);
  summary = counted(summary, gone);
  notes = noted(notes, gone);
  let unsaved: Result<never, StepError> | undefined;
  deps.progress.start(threads.length, `${input.group.name} (group inbox)`);
  // Every place of the limit stays busy, and the threads are recorded oldest first all the same: the
  // next run starts from the newest thread recorded, so one recorded while an older thread was still
  // in progress would leave that older thread behind the mark if the run stopped there.
  await inPool(
    threads,
    input.concurrency,
    async (thread) => {
      deps.progress.begin(thread.topic);
      const outcome = await renderOne(deps, input, current, place, thread);
      deps.progress.step(thread.topic);
      return outcome;
    },
    inOrder(threads, async (thread, done) => {
      // The row first: a row on disk with no state is given again by the next run, a state with no row
      // never is.
      const advanced = done.apply(current);
      const reported = abandonedNotes(noted(notes, [done]), state, advanced, listing);
      const recorded = await recordAll(input, done.changes ?? [], { kind: KIND, source: labelOf(input), notes: reported });
      if (!recorded.ok) {
        unsaved = err(recorded.error);
        return false;
      }
      const saved = done.left === true ? ok(undefined) : await save(deps, `${root}/${GROUP_STATE_FILE}`, advanced);
      if (!saved.ok) {
        unsaved = saved;
        return false;
      }
      current = advanced;
      if (done.refusedLinks !== undefined) await refusedLinks.note(thread.id, done.refusedLinks);
      summary = counted(summary, [done]);
      notes = noted(notes, [done]);
      return true;
    })
  );
  deps.progress.done();
  if (unsaved !== undefined) return unsaved;
  // Saved once at the end as well as per thread, which is what the other two sources do. A group
  // that gained nothing renders nothing, so nothing is recorded as it goes and nothing saved: its state
  // then carried the date of the last run that happened to find work, and the run report called it
  // stale on the strength of that.
  // The day is kept only here, once every thread in reach has been tried: kept any earlier, a run
  // stopped halfway would leave the rest of a widened reach below the watermark for good.
  const reported = abandonedNotes(notes, state, current, listing);
  const recorded = await recordAll(input, [], { kind: KIND, source: labelOf(input), notes: reported });
  if (!recorded.ok) return err(recorded.error);
  const finished = await save(deps, `${root}/${GROUP_STATE_FILE}`, { ...current, since: input.since });
  if (!finished.ok) return finished;
  await writeReport(deps, input, root, labelOf(input), summary, reported);
  return ok({ id: input.group.id, kind: KIND, source: labelOf(input), summary, notes: reported });
};

// A day given by hand before the one the threads were filed under gets the old threads again: the mark
// of the last prune goes.
const withinReach = (state: GroupState, since: string | undefined): GroupState => reachingBack(state, { [state.source.id]: state.since }, since);

export const createSyncGroup =
  (deps: SyncGroupDeps): SyncGroup =>
  async (input) => {
    const root = groupRoot(deps.kbRoot, input.group.name);
    const state = withinReach(await loadState(deps, `${root}/${GROUP_STATE_FILE}`, input.group), input.since);
    const listed = await deps.reader.threads(input.group.id);
    if (!listed.ok) return refusedStep('listThreads', listed.error);
    const refusedLinks = await askRefusedLinks(input.dryRun ? undefined : deps.refusedLinks, root, linkingThreads(state.threads));
    const fresh = freshThreads(listed.value, state, input.since, dayOfRun(deps.clock.nowIso()), refusedLinks.opened);
    if (input.dryRun) return ok({ id: input.group.id, kind: KIND, source: labelOf(input), summary: { ...EMPTY, queued: fresh.length }, notes: NO_NOTES });
    return render(deps, input, { ...state, version: GROUP_STATE_VERSION }, root, fresh, listed.value, refusedLinks);
  };
