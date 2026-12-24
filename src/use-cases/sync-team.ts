import { renderPostDocument } from '../domain/channel-document.ts';
import { channelIndexPage } from '../domain/channel-index.ts';
import { INDEX_FILE } from '../domain/index-page.ts';
import { postTitle } from '../domain/channel-post.ts';
import { safeSegment, sameIgnoringCase } from '../domain/kb-path.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { Change } from '../domain/change-row.ts';
import { postRemoved, postWritten } from '../domain/channel-changes.ts';
import type { PostOf } from '../domain/channel-changes.ts';
import {
  TEAM_STATE_VERSION,
  channelWork,
  emptyTeamState,
  parseTeamState,
  planPostFiles,
  serializeTeamState,
  teamRootName,
  messageMarks,
  withChannelCursor,
  withMarks,
  withPost,
  withoutPost,
} from '../domain/team-state.ts';
import type { ChannelState, PlannedPost, PostRecord, TeamState } from '../domain/team-state.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { latestById, widens } from '../domain/sync-window.ts';
import { withoutPruneMark } from '../domain/prune-mark.ts';
import type { Clock } from './ports/clock.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { Progress } from './ports/progress.ts';
import type { StepError } from './ports/step-error.ts';
import type { ChannelSummary, PostsDelta, TeamReader, TeamReaderError, TeamSummary } from './ports/team-reader.ts';
import type { RunNotes, RunSummary, SourceRun } from './sync-site.ts';
import { writeReport } from './sync-site.ts';
import { clearAttempt, forgetAttempts, gaveUpNotes, givenUpNotes, isGivenUp, nextAttempt, recordAttempt } from '../domain/retry-ledger.ts';
import type { ChannelPost } from '../domain/channel-post.ts';
import { NO_ACCESS_REASON, withGaveUp } from '../domain/report.ts';
import { heldInPlace, letGo, putBack, setAside } from './put-aside.ts';
import { recordAll, recordRows } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';
import { refusedAccess } from './thread-links.ts';
import type { SetAside, WriteDown } from './put-aside.ts';

// The kind of this source, in the run it answers with and in its dry run.
const KIND = 'team' as const;

export const TEAM_STATE_FILE = '.sync-state.json';

export type SyncTeamDeps = {
  readonly reader: TeamReader;
  readonly files: Files;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly progress: Progress;
  readonly kbRoot: string;
  // How long a path may be as ask-marcel-office-sync writes it: Windows' limit less what stands in front of the
  // knowledge base on disk. Absent, names are not cut for length.
  readonly pathBudget?: number;
  // The zone the knowledge base counts its days in, which the channel page lists each post under.
  readonly timezone: string;
  // Where the files this sync lets go that would not move under the archive are written down, so a
  // later run moves them. Absent, such a file is only logged.
  readonly writeDown?: WriteDown;
};

// A team is synced channel by channel, the way a site is synced library by library, and for the
// same reason: each channel keeps its own cursor, so one that fails costs itself and not the rest.
// Only posts last changed on or after `since` are written; absent, every post is.
export type SyncTeamInput = RunFiles & {
  readonly team: TeamSummary;
  readonly channels: ReadonlyArray<ChannelSummary>;
  readonly dryRun: boolean;
  readonly concurrency: number;
  readonly since?: string;
};

export type SyncTeam = (input: SyncTeamInput) => Promise<Result<SourceRun, StepError>>;

const EMPTY: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

const failed = (step: string, cause: string, message: string): Result<never, StepError> => ({ ok: false, error: { step, cause, message } });

export const teamRoot = (kbRoot: string, name: string): string => `${kbRoot}/${teamRootName(name)}`;

type Roots = { readonly root: string };

// A channel's own folder under the team.
const channelRoots = (deps: SyncTeamDeps, team: TeamSummary, channel: ChannelSummary): Roots => ({
  root: `${teamRoot(deps.kbRoot, team.name)}/${safeSegment(channel.name)}`,
});

const loadState = async (deps: SyncTeamDeps, path: string, team: TeamSummary): Promise<TeamState> => {
  const text = await deps.files.readText(path);
  if (!text.ok) return emptyTeamState(team.id, team.name);
  const parsed = parseJson(text.value);
  if (!parsed.ok) return emptyTeamState(team.id, team.name);
  const state = parseTeamState(parsed.value);
  if (state.ok) return state.value;
  // Left where it is and started over in memory, never written back over: the documents on disk are
  // the valuable half, and a run that cannot read its own notes should re-file them rather than
  // delete what it cannot account for.
  deps.logger.warn('team-state.unreadable', { team: team.id, cause: state.error.message });
  return emptyTeamState(team.id, team.name);
};

type Done = {
  readonly apply: (state: TeamState) => TeamState;
  readonly counted: Partial<RunSummary>;
  readonly notes: Partial<RunNotes>;
  readonly changes?: ReadonlyArray<Change>;
};

// Named for the report as `<channel>/<title>`: a post is found by its channel first, and a title
// alone would leave two channels' posts indistinguishable in one list.
const reportName = (channel: ChannelSummary, title: string): string => `${channel.name}/${title}`;

// The version a post had before this write, set aside under the day of the run so the knowledge base
// keeps it, whether the post stays at its path or a new title moved it. Put back when the write fails.
const setAsideBefore = async (deps: SyncTeamDeps, before: PostRecord | undefined): Promise<SetAside> => {
  const aside = await setAside(deps, before === undefined ? [] : [before.file]);
  for (const missed of aside.failed) deps.logger.warn('supersede.failed', { path: missed.path, cause: missed.error.kind });
  return aside;
};

type ChannelContext = { readonly deps: SyncTeamDeps; readonly input: SyncTeamInput; readonly channel: ChannelSummary; readonly roots: Roots };

const postOf = (context: ChannelContext): PostOf => ({ teamId: context.input.team.id, team: context.input.team.name, channelId: context.channel.id, kbRoot: context.deps.kbRoot });

const NOTHING_ASIDE: SetAside = { moved: [], failed: [] };

// A write that did not happen: the version before goes back where it was, and the post is tried
// again on the next run, three runs in all.
const notPosted = async (context: ChannelContext, state: TeamState, post: ChannelPost, title: string, aside: SetAside, reason: string): Promise<Done> => {
  const { deps, channel } = context;
  for (const missed of await putBack(deps, aside)) deps.logger.warn('restore.failed', { path: missed.path, cause: missed.error.kind });
  const attempt = nextAttempt(state.retry?.[post.id], post.lastModified, reportName(channel, title), reason);
  // Out of tries now: named under its own heading, not as a failure the next run will try again.
  const notes = isGivenUp(attempt, post.lastModified) ? {} : { failed: [{ path: reportName(channel, title), reason }] };
  return { apply: (carried) => ({ ...carried, retry: recordAttempt(carried.retry, post.id, attempt) }), counted: { failed: 1 }, notes };
};

type Landed = { readonly post: ChannelPost; readonly file: string; readonly title: string; readonly before: PostRecord | undefined; readonly archived: string | undefined };

// A post whose note landed: its record, with the marks of its messages, and its row.
const posted = (context: ChannelContext, landed: Landed): Done => {
  const { post, file, title, before, archived } = landed;
  const { channel } = context;
  const record: PostRecord = { file, lastModified: post.lastModified, title, from: post.author, ...(post.messages === undefined ? {} : { messages: messageMarks(post.messages) }) };
  const change = postWritten({ of: postOf(context), post, before, after: record, archived });
  return {
    apply: (carried) => ({ ...withPost(carried, channel.id, channel.name, post.id, record), retry: clearAttempt(carried.retry, post.id) }),
    counted: { converted: 1 },
    notes: {},
    changes: change === undefined ? [] : [change],
  };
};

// A version before that would not move aside, held open most often, would be lost to a write at its
// own path, so the post waits for a run that can move it.
const writeOne = async (context: ChannelContext, state: TeamState, planned: PlannedPost): Promise<Done> => {
  const { deps, input, channel } = context;
  const { post, file } = planned;
  const title = file.slice(file.lastIndexOf('/') + 1, -'.md'.length);
  const markdown = await deps.reader.postMarkdown(input.team.id, channel.id, post.id);
  if (!markdown.ok) {
    deps.logger.warn('post.failed', { post: post.id, cause: markdown.error.kind });
    return notPosted(context, state, post, title, NOTHING_ASIDE, markdown.error.message);
  }
  const before = state.channels[channel.id]?.posts[post.id];
  const aside = await setAsideBefore(deps, before);
  const held = sameIgnoringCase(before?.file ?? '', file) ? await heldInPlace(deps, aside) : undefined;
  if (held !== undefined) return notPosted(context, state, post, title, aside, held);
  const written = await deps.files.writeText(
    file,
    renderPostDocument({
      post,
      team: input.team.name,
      teamId: input.team.id,
      channel: channel.name,
      channelId: channel.id,
      markdown: markdown.value,
      syncedAt: deps.clock.nowIso(),
    })
  );
  if (!written.ok) {
    deps.logger.warn('post.failed', { post: post.id, cause: written.error.kind });
    return notPosted(context, state, post, title, aside, written.error.message);
  }
  // Landed: a file of the version before that would not move is no longer the post's.
  await letGo(deps, aside);
  return posted(context, { post, file, title, before, archived: aside.moved[0]?.to });
};

// A post deleted in Teams goes under the archive and gives its row, at the time Graph deleted it.
const archiveGone = async (
  context: ChannelContext,
  gone: { readonly id: string; readonly record: PostRecord },
  when: string | undefined
): Promise<Done & { readonly changes: ReadonlyArray<Change> }> => {
  const { deps, channel } = context;
  const aside = await setAside(deps, [gone.record.file]);
  await letGo(deps, aside);
  for (const missed of aside.failed) deps.logger.warn('archive.failed', { path: missed.path, cause: missed.error.kind });
  return {
    apply: (carried) => withoutPost(carried, channel.id, gone.id),
    counted: { archived: 1 },
    notes: { archived: [{ path: reportName(channel, gone.record.title), reason: 'deleted in Teams' }] },
    changes: [postRemoved(postOf(context), gone.id, gone.record, aside.moved[0]?.to, when)],
  };
};

const counted = (summary: RunSummary, results: ReadonlyArray<Done>): RunSummary =>
  results.reduce(
    (carried, done) => ({
      ...carried,
      converted: carried.converted + (done.counted.converted ?? 0),
      archived: carried.archived + (done.counted.archived ?? 0),
      failed: carried.failed + (done.counted.failed ?? 0),
    }),
    summary
  );

const noted = (notes: RunNotes, results: ReadonlyArray<Done>): RunNotes => ({
  ...notes,
  failed: [...notes.failed, ...results.flatMap((done) => done.notes.failed ?? [])],
  archived: [...notes.archived, ...results.flatMap((done) => done.notes.archived ?? [])],
});

type Progressing = {
  readonly summary: RunSummary;
  readonly notes: RunNotes;
  readonly state: TeamState;
  // The ledger as the run found it: a post out of tries since then is one this run gave up on.
  readonly before: TeamState['retry'];
};

const fold = (carried: Progressing, results: ReadonlyArray<Done>): Progressing => ({
  summary: counted(carried.summary, results),
  notes: noted(carried.notes, results),
  state: results.reduce((state, done) => done.apply(state), carried.state),
  before: carried.before,
});

// A post the changes say was deleted leaves the ledger as it leaves the disk, written or not: one given
// up on would otherwise be named as failed in every report for good.
const forgetting = (progressing: Progressing, posts: ReadonlyArray<ChannelPost>): Progressing => ({
  ...progressing,
  state: {
    ...progressing.state,
    retry: forgetAttempts(
      progressing.state.retry,
      posts.filter((post) => post.deleted).map((post) => post.id)
    ),
  },
});

const save = async (deps: SyncTeamDeps, input: SyncTeamInput, progressing: Progressing, rows: ReadonlyArray<Change> = []): Promise<Result<undefined, StepError>> => {
  // The rows first: a row on disk with no state is given again by the next run, a state with no row
  // never is.
  const notes = withGaveUp(progressing.notes, gaveUpNotes(progressing.before, progressing.state.retry));
  const recorded = await recordAll(input, rows, { kind: KIND, source: input.team.name, notes });
  if (!recorded.ok) return err(recorded.error);
  const written = await deps.files.writeText(
    `${teamRoot(deps.kbRoot, input.team.name)}/${TEAM_STATE_FILE}`,
    serializeTeamState({ ...progressing.state, lastRun: deps.clock.nowIso() })
  );
  return written.ok ? ok(undefined) : failed('saveState', written.error.kind, written.error.message);
};

const writeWindow = async (context: ChannelContext, state: TeamState, window: ReadonlyArray<PlannedPost>): Promise<ReadonlyArray<Done>> =>
  Promise.all(
    window.map((planned) => {
      // Named for the reader by its title, never by the id Teams keys it under.
      const title = postTitle(planned.post);
      context.deps.progress.begin(title);
      return writeOne(context, state, planned).then((done) => {
        context.deps.progress.step(title);
        return done;
      });
    })
  );

const writePosts = async (context: ChannelContext, carried: Progressing, planned: ReadonlyArray<PlannedPost>): Promise<Result<Progressing, StepError>> => {
  let progressing = carried;
  for (let at = 0; at < planned.length; at += context.input.concurrency) {
    const results = await writeWindow(context, progressing.state, planned.slice(at, at + context.input.concurrency));
    progressing = fold(progressing, results);
    const rows = results.flatMap((done) => done.changes ?? []);
    const saved = await save(context.deps, context.input, progressing, rows);
    if (!saved.ok) return saved;
  }
  return ok(progressing);
};

// The cursor moves only once every post the delta reported has landed. A post that failed to
// render is not in the ledger, so a cursor that moved past it would never ask for it again; kept
// where it was, the next run re-reads the delta, skips by `lastModified` what already landed, and
// tries the one that did not once more. A post that never renders keeps its channel re-reading
// the delta every run, and the report names it every run, which is the honest price.
const cursorAfter = (before: Progressing, after: Progressing, deltaLink: string | undefined): string | undefined =>
  after.summary.failed > before.summary.failed ? undefined : deltaLink;

// A day earlier than the one the cursor was taken under: what the cursor passed over never comes back
// through it. It is read out first all the same, so a post deleted since the last run is still put
// aside, then the channel is read again from the new day for what the narrower reach passed over; a
// post already filed is left as it is.
const postsFor = async (deps: SyncTeamDeps, input: SyncTeamInput, channel: ChannelSummary, known: ChannelState | undefined): Promise<Result<PostsDelta, TeamReaderError>> => {
  const drained = await deps.reader.postsDelta(input.team.id, channel.id, known?.deltaLink, input.since);
  if (!drained.ok || !(widens(known?.since, input.since) || withoutReplies(known))) return drained;
  const whole = await deps.reader.postsDelta(input.team.id, channel.id, undefined, input.since);
  return whole.ok ? ok({ ...whole.value, posts: latestById([...drained.value.posts, ...whole.value.posts]) }) : whole;
};

// A cursor from before the rows was taken without the replies of each post, and every page it reads
// on lacks them too: the channel is read again from the start one time, with them.
const withoutReplies = (known: ChannelState | undefined): boolean => known?.deltaLink !== undefined && known.replies !== true;

// The channel as a reader scans it, made from what the run holds. A page that will not write is logged
// and leaves the run standing: the posts themselves already landed.
const writeIndex = async (context: ChannelContext, state: TeamState): Promise<void> => {
  const { deps, channel, roots } = context;
  const path = `${roots.root}/${INDEX_FILE}`;
  const written = await deps.files.writeText(path, channelIndexPage(channel.name, roots.root, state.channels[channel.id], deps.timezone));
  if (!written.ok) deps.logger.warn('index.failed', { path, cause: written.error.kind });
};

const noAccess = (carried: Progressing, channel: ChannelSummary): Progressing => {
  const note = { path: channel.name, reason: NO_ACCESS_REASON, place: channel.name };
  return { ...carried, summary: { ...carried.summary, skipped: carried.summary.skipped + 1 }, notes: { ...carried.notes, skipped: [...carried.notes.skipped, note] } };
};

// A channel whose posts Graph will not list costs itself, as a post that will not render does: named
// in the report, with no cursor kept, so the next run reads it again, while the other channels land.
// Graph refuses the delta of some channels outright (`Parameter 'DeltaToken' not supported`). A
// lapsed sign-in is not such a refusal: it would fail every channel, so it ends the run.
// A 403 is a channel the person has no access to, as a private channel they are not in: left in place,
// not failed, and asked once more by the next run.
const unread = (deps: SyncTeamDeps, carried: Progressing, channel: ChannelSummary, error: TeamReaderError): Result<Progressing, StepError> => {
  if (refusedAccess(error)) return ok(noAccess(carried, channel));
  deps.logger.warn('team.channel-unread', { channel: channel.id, cause: error.kind });
  const note = { path: channel.name, reason: `its posts could not be listed: ${error.message}` };
  return ok({ ...carried, summary: { ...carried.summary, failed: carried.summary.failed + 1 }, notes: { ...carried.notes, failed: [...carried.notes.failed, note] } });
};

const syncChannel = async (deps: SyncTeamDeps, input: SyncTeamInput, carried: Progressing, channel: ChannelSummary): Promise<Result<Progressing, StepError>> => {
  const context: ChannelContext = { deps, input, channel, roots: channelRoots(deps, input.team, channel) };
  const delta = await postsFor(deps, input, channel, carried.state.channels[channel.id]);
  if (!delta.ok) return delta.error.kind === 'auth' ? failed('postsDelta', delta.error.kind, delta.error.message) : unread(deps, carried, channel, delta.error);
  const work = channelWork(carried.state, channel.id, delta.value.posts, input.since);
  if (input.dryRun) return ok({ ...carried, summary: { ...carried.summary, queued: carried.summary.queued + work.write.length } });
  deps.progress.start(work.write.length, `${input.team.name} / ${channel.name}`);
  const written = await writePosts(context, carried, planPostFiles(context.roots.root, work.write, carried.state, channel.id, context.deps.pathBudget, context.deps.timezone));
  deps.progress.done();
  if (!written.ok) return written;
  const gone = await Promise.all(work.archive.map((entry) => archiveGone(context, entry, delta.value.posts.find((post) => post.id === entry.id)?.lastModified)));
  const goneRows = await recordRows(
    input.recordChanges,
    gone.flatMap((done) => done.changes)
  );
  if (!goneRows.ok) return err(goneRows.error);
  const folded = forgetting(fold(written.value, gone), delta.value.posts);
  const done = { ...folded, state: withMarks(folded.state, channel.id, delta.value.posts) };
  await writeIndex(context, done.state);
  return ok({ ...done, state: withChannelCursor(done.state, channel.id, channel.name, cursorAfter(carried, done, delta.value.deltaLink), input.since) });
};

const syncChannels = async (deps: SyncTeamDeps, input: SyncTeamInput, state: TeamState): Promise<Result<Progressing, StepError>> => {
  let progressing: Progressing = { summary: EMPTY, notes: NO_NOTES, state, before: state.retry };
  for (const channel of input.channels) {
    const synced = await syncChannel(deps, input, progressing, channel);
    if (!synced.ok) return synced;
    progressing = synced.value;
  }
  return ok(progressing);
};

// A day given by hand before the one a chosen channel was read under gets the old posts again: the mark
// of the last prune goes, for the whole team.
const withinReach = (state: TeamState, input: SyncTeamInput): TeamState =>
  input.channels.some((channel) => widens(state.channels[channel.id]?.since, input.since)) ? withoutPruneMark(state) : state;

export const createSyncTeam =
  (deps: SyncTeamDeps): SyncTeam =>
  async (input) => {
    if (input.channels.length === 0) return failed('sync', 'no-channel', `no channel chosen for ${input.team.name}`);
    const loaded = withinReach(await loadState(deps, `${teamRoot(deps.kbRoot, input.team.name)}/${TEAM_STATE_FILE}`, input.team), input);
    const done = await syncChannels(deps, input, { ...loaded, version: TEAM_STATE_VERSION });
    if (!done.ok) return done;
    if (input.dryRun) return ok({ id: input.team.id, kind: KIND, source: input.team.name, summary: done.value.summary, notes: NO_NOTES });
    // Saved once at the end as well as per window, so a run that found nothing to write still
    // stamps its own file rather than carrying the date of the last run that found work.
    const saved = await save(deps, input, done.value);
    if (!saved.ok) return saved;
    const after = done.value.state.retry;
    const notes = withGaveUp({ ...done.value.notes, givenUp: givenUpNotes(after) }, gaveUpNotes(loaded.retry, after));
    await writeReport(deps, input, teamRoot(deps.kbRoot, input.team.name), input.team.name, done.value.summary, notes);
    return ok({ id: input.team.id, kind: KIND, source: input.team.name, summary: done.value.summary, notes });
  };
