import { newestRepliesLine, renderPostDocument } from '../domain/channel-document.ts';
import { channelIndexPage } from '../domain/channel-index.ts';
import { INDEX_FILE } from '../domain/index-page.ts';
import { postTitle, withNewestReplies } from '../domain/channel-post.ts';
import { safeSegment, sameIgnoringCase } from '../domain/kb-path.ts';
import type { Result } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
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
  unnamedPosts,
  messageMarks,
  withChannelCursor,
  withMarks,
  withPost,
  withoutPost,
} from '../domain/team-state.ts';
import type { ChannelState, PlannedPost, PostRecord, TeamState } from '../domain/team-state.ts';
import { latestById, widens } from '../domain/sync-window.ts';
import { reachingBack } from '../domain/prune-mark.ts';
import { saveStateWith } from './paced-states.ts';
import type { SaveState } from './paced-states.ts';
import type { Clock } from './ports/clock.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { Progress } from './ports/progress.ts';
import { refusedStep } from './refused-step.ts';
import type { StepError } from './ports/step-error.ts';
import { readState } from './state-file.ts';
import type { Filed } from '../domain/folder-owner.ts';
import type { ChannelSummary, CutPost, PostsDelta, TeamReader, TeamReaderError, TeamSummary } from './ports/team-reader.ts';
import type { RefusedPart, RunNotes, RunSummary, SourceRun } from './sync-site.ts';
import { writeReport } from './sync-site.ts';
import {
  clearAttempt,
  cursorWaited,
  dueAttempts,
  forgetAttempts,
  gaveUpNotes,
  givenUpNotes,
  holdsCursor,
  isGivenUp,
  isLeftAlone,
  lastAsked,
  nextAttempt,
  recordAttempt,
} from '../domain/retry-ledger.ts';
import type { Attempt } from '../domain/retry-ledger.ts';
import { dayOfRun, isBusyKind, lastTriesLast } from '../domain/retry-policy.ts';
import { tried } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import type { ChannelPost } from '../domain/channel-post.ts';
import { NO_ACCESS_REASON, cutPostEntry, withGaveUp } from '../domain/report.ts';
import type { ReportEntry } from '../domain/report.ts';
import { heldInPlace, letGo, putBack, setAside } from './put-aside.ts';
import { recordAll, recordRows } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';
import { refusedAccess } from './thread-links.ts';
import { notFound } from './graph-status.ts';
import type { SetAside, WriteDown } from './put-aside.ts';

// The kind of this source, in the run it answers with and in its dry run.
const KIND = 'team' as const;

export const TEAM_STATE_FILE = '.sync-state.json';

export type SyncTeamDeps = {
  // How the state is saved after each item. Absent, it is written each time.
  readonly saveState?: SaveState;
  // How the one try a day of an item out of tries is made. Absent, it is made like any other.
  readonly lastTries?: LastTries;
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
  readonly lastRun?: string;
};

// A team is synced channel by channel, the way a site is synced library by library, and for the
// same reason: each channel keeps its own cursor, so one that fails costs itself and not the rest.
// Only posts last changed on or after `since` are written; absent, every post is.
export type SyncTeamInput = RunFiles & {
  readonly team: TeamSummary & Filed;
  readonly channels: ReadonlyArray<ChannelSummary>;
  readonly dryRun: boolean;
  readonly concurrency: number;
  readonly since?: string;
};

export type SyncTeam = (input: SyncTeamInput) => Promise<Result<SourceRun, StepError>>;

const EMPTY: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

const failed = (step: string, cause: string, message: string): Result<never, StepError> => ({ ok: false, error: { step, cause, message } });

// `folder` is the one of the copy that the team has, when its name does not say it.
export const teamRoot = (kbRoot: string, { name, folder = teamRootName(name) }: Pick<TeamSummary, 'name'> & Filed): string => `${kbRoot}/${folder}`;

type Roots = { readonly root: string };

// A channel's own folder under the team.
const channelRoots = (deps: SyncTeamDeps, team: SyncTeamInput['team'], channel: ChannelSummary): Roots => ({
  root: `${teamRoot(deps.kbRoot, team)}/${safeSegment(channel.name)}`,
});

// A state this code cannot use is left where it is and started over in memory, never written back over: the documents
// on disk are the valuable half, and a run that cannot use its own notes should re-file them rather than delete what
// it cannot account for.
const loadState = async (deps: SyncTeamDeps, team: SyncTeamInput['team']): Promise<Result<TeamState, StepError>> => {
  const held = await readState(deps.files, `${teamRoot(deps.kbRoot, team)}/${TEAM_STATE_FILE}`, parseTeamState, ({ message }) =>
    deps.logger.warn('team-state.unreadable', { team: team.id, cause: message })
  );
  return held.ok ? ok(held.value ?? emptyTeamState(team.id, team.name)) : held;
};

type Done = {
  readonly apply: (state: TeamState) => TeamState;
  readonly counted: Partial<RunSummary>;
  readonly notes: Partial<RunNotes>;
  readonly changes?: ReadonlyArray<Change>;
  // Microsoft was busy or did not answer.
  readonly busy?: boolean;
};

// A post not asked for in this run: it stays as it was.
const NOT_ASKED: Done = { apply: (carried) => carried, counted: {}, notes: {} };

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
  const failure = nextAttempt(state.retry?.[post.id], post.lastModified, reportName(channel, title), reason, dayOfRun(deps.clock.nowIso()));
  // The cursor waits for it no longer: the post is looked for in its channel, whatever that is called by then.
  const attempt = cursorWaited(failure) ? { ...failure, place: channel.id } : failure;
  // Out of tries now: named under its own heading, not as a failure the next run will try again.
  const notes = isGivenUp(attempt, post.lastModified) ? {} : { failed: [{ path: reportName(channel, title), reason }] };
  return { apply: (carried) => ({ ...carried, retry: recordAttempt(carried.retry, post.id, attempt) }), counted: { failed: 1 }, notes };
};

// What the library made of a post, and the post as its note shows it: with all of its replies, or with
// the newest ones and the line of the report that says so.
type Shown = { readonly post: ChannelPost; readonly markdown: string; readonly left: ReadonlyArray<ReportEntry> };

const shownPost = (post: ChannelPost, read: string | CutPost, name: string): Shown => {
  if (typeof read === 'string') return { post, markdown: read, left: [] };
  const held = withNewestReplies(post, read.newestReplies);
  return { post: held.post, markdown: `${read.text}\n\n${newestRepliesLine(read.newestReplies)}`, left: [cutPostEntry(name, read.newestReplies, held.older)] };
};

type Landed = {
  readonly left: ReadonlyArray<ReportEntry>;
  readonly post: ChannelPost;
  readonly file: string;
  readonly title: string;
  readonly before: PostRecord | undefined;
  readonly archived: string | undefined;
};

// A post whose note landed: its record, with the marks of its messages, and its row.
const posted = (context: ChannelContext, landed: Landed): Done => {
  const { post, file, title, before, archived, left } = landed;
  const { channel } = context;
  const record: PostRecord = { file, lastModified: post.lastModified, title, from: post.author, ...(post.messages === undefined ? {} : { messages: messageMarks(post.messages) }) };
  const change = postWritten({ of: postOf(context), post, before, after: record, archived });
  return {
    apply: (carried) => ({ ...withPost(carried, channel.id, channel.name, post.id, record), retry: clearAttempt(carried.retry, post.id) }),
    counted: { converted: 1, skipped: left.length },
    notes: { skipped: left },
    changes: change === undefined ? [] : [change],
  };
};

// A version before that would not move aside, held open most often, would be lost to a write at its
// own path, so the post waits for a run that can move it.
const writeOne = async (context: ChannelContext, state: TeamState, planned: PlannedPost): Promise<Done> => {
  const { deps, input, channel } = context;
  const { post, file } = planned;
  const title = file.slice(file.lastIndexOf('/') + 1, -'.md'.length);
  if (post.unread !== undefined) {
    deps.logger.warn('post.replies-unread', { post: post.id });
    return { ...(await notPosted(context, state, post, title, NOTHING_ASIDE, `some of its replies could not be read: ${post.unread.reason}`)), busy: post.unread.busy };
  }
  const markdown = await deps.reader.postMarkdown(input.team.id, channel.id, post.id);
  if (!markdown.ok) {
    deps.logger.warn('post.failed', { post: post.id, cause: markdown.error.kind });
    return { ...(await notPosted(context, state, post, title, NOTHING_ASIDE, markdown.error.message)), busy: isBusyKind(markdown.error.kind) };
  }
  const before = state.channels[channel.id]?.posts[post.id];
  const aside = await setAsideBefore(deps, before);
  const held = sameIgnoringCase(before?.file ?? '', file) ? await heldInPlace(deps, aside) : undefined;
  if (held !== undefined) return notPosted(context, state, post, title, aside, held);
  const shown = shownPost(post, markdown.value, reportName(channel, title));
  const written = await deps.files.writeText(
    file,
    renderPostDocument({
      post: shown.post,
      team: input.team.name,
      teamId: input.team.id,
      channel: channel.name,
      channelId: channel.id,
      markdown: shown.markdown,
      syncedAt: deps.clock.nowIso(),
    })
  );
  if (!written.ok) {
    deps.logger.warn('post.failed', { post: post.id, cause: written.error.kind });
    return notPosted(context, state, post, title, aside, written.error.message);
  }
  // Landed: a file of the version before that would not move is no longer the post's.
  await letGo(deps, aside);
  return posted(context, { post: shown.post, left: shown.left, file, title, before, archived: aside.moved[0]?.to });
};

// A post out of tries has its one try a day, which the run can leave for the next one.
const writeOrLeave = async (context: ChannelContext, state: TeamState, planned: PlannedPost): Promise<Done> => {
  const { post } = planned;
  const done = await tried(
    context.deps.lastTries,
    isGivenUp(state.retry?.[post.id], post.lastModified),
    async () => writeOne(context, state, planned),
    (one) => one.busy === true
  );
  return done ?? NOT_ASKED;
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
      skipped: carried.skipped + (done.counted.skipped ?? 0),
    }),
    summary
  );

const noted = (notes: RunNotes, results: ReadonlyArray<Done>): RunNotes => ({
  ...notes,
  skipped: [...notes.skipped, ...results.flatMap((done) => done.notes.skipped ?? [])],
  failed: [...notes.failed, ...results.flatMap((done) => done.notes.failed ?? [])],
  archived: [...notes.archived, ...results.flatMap((done) => done.notes.archived ?? [])],
});

type Progressing = {
  readonly summary: RunSummary;
  readonly notes: RunNotes;
  readonly state: TeamState;
  readonly refusedParts?: ReadonlyArray<RefusedPart>;
  // The notes about a whole channel that was refused.
  readonly later: ReadonlyArray<ReportEntry>;
  // The ledger as the run found it: a post out of tries since then is one this run gave up on.
  readonly before: TeamState['retry'];
};

const fold = (carried: Progressing, results: ReadonlyArray<Done>): Progressing => ({
  ...carried,
  summary: counted(carried.summary, results),
  notes: noted(carried.notes, results),
  state: results.reduce((state, done) => done.apply(state), carried.state),
  before: carried.before,
});

// A post the changes say was deleted leaves the ledger as it leaves the disk, written or not: one given
// up on would otherwise be named as failed in every report for good.
const forgetting = (progressing: Progressing, posts: ReadonlyArray<ChannelPost>, missing: ReadonlyArray<string>): Progressing => ({
  ...progressing,
  state: {
    ...progressing.state,
    retry: forgetAttempts(progressing.state.retry, [...missing, ...posts.filter((post) => post.deleted).map((post) => post.id)]),
  },
});

const recordSoFar = async (input: SyncTeamInput, progressing: Progressing, rows: ReadonlyArray<Change> = []): Promise<Result<void, StepError>> => {
  const notes = withGaveUp(progressing.notes, gaveUpNotes(progressing.before, progressing.state.retry));
  return recordAll(input, rows, { kind: KIND, source: input.team.name, notes, later: progressing.later });
};

const save = async (deps: SyncTeamDeps, input: SyncTeamInput, progressing: Progressing, rows: ReadonlyArray<Change> = []): Promise<Result<undefined, StepError>> => {
  // The rows first: a row on disk with no state is given again by the next run, a state with no row
  // never is.
  const recorded = await recordSoFar(input, progressing, rows);
  if (!recorded.ok) return err(recorded.error);
  const written = await saveStateWith(deps, `${teamRoot(deps.kbRoot, input.team)}/${TEAM_STATE_FILE}`, () =>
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
      return writeOrLeave(context, state, planned).then((done) => {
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

// The cursor waits for a post that failed to render, three runs: the next run re-reads the delta, skips by
// `lastModified` what already landed, and tries the one that did not once more. Then it goes on, and the
// post is looked for by its id: one post that never renders does not have its channel read again on every run.
const cursorAfter = (before: Progressing, after: Progressing, deltaLink: string | undefined): string | undefined =>
  holdsCursor(before.state.retry, after.state.retry) ? undefined : deltaLink;

// `own` are the posts of this channel that the cursor went past, and that are still to be asked for. `lost`
// are those of version 0.3.0, which kept no id of their channel but the name it had, and a name can go to
// another channel: each channel is searched one time for them, and one that refuses it, one time a day. Only a read of the channel from its start
// names them again: once a day for a post given up, while there is one.
type DuePosts = { readonly own: ReadonlyArray<string>; readonly lost: ReadonlyArray<string> };

const duePosts = (deps: SyncTeamDeps, state: TeamState, channel: ChannelSummary): DuePosts => {
  const today = dayOfRun(deps.clock.nowIso());
  const due = dueAttempts(state.retry, today).flatMap((id) => {
    const attempt = state.retry?.[id];
    return attempt === undefined ? [] : [{ id, attempt }];
  });
  return {
    own: due.filter(({ attempt }) => attempt.place === channel.id).map(({ id }) => id),
    lost: due.filter(({ attempt }) => isLost(attempt) && attempt.searched?.includes(channel.id) !== true && attempt.searchRefused?.[channel.id] !== today).map(({ id }) => id),
  };
};

const isLost = (attempt: Attempt): boolean => attempt.asked !== undefined && attempt.place === undefined;

// What a read of the channel from its start says of the posts with no known channel: one it names is of this
// channel, whether this run could write it or not, and any other is not.
const searchedFor = (state: TeamState, channel: ChannelSummary, lost: ReadonlyArray<string>, posts: ReadonlyArray<ChannelPost>): TeamState => {
  const retry = lost.reduce<TeamState['retry']>((ledger, id) => {
    const attempt = ledger?.[id];
    if (attempt === undefined || !isLost(attempt)) return ledger;
    const held = posts.some((post) => post.id === id);
    return recordAttempt(ledger, id, held ? { ...attempt, place: channel.id } : { ...attempt, searched: [...(attempt.searched ?? []), channel.id] });
  }, state.retry);
  return { ...state, retry };
};

// The channels in the order of the run: those with posts to ask for again at the end, the one that waits
// longest first, so three channels that never answer do not keep the others from their turn.
const inTurn = (deps: SyncTeamDeps, state: TeamState, channels: ReadonlyArray<ChannelSummary>): ReadonlyArray<ChannelSummary> =>
  lastTriesLast(channels, (channel) => {
    const { own, lost } = duePosts(deps, state, channel);
    const days = [...own.map((id) => state.retry?.[id]?.asked ?? ''), ...lost.map((id) => state.retry?.[id]?.searchRefused?.[channel.id] ?? '')];
    return days.toSorted(compareText)[0];
  });

const isNamed = (delta: PostsDelta, id: string): boolean => delta.posts.some((post) => post.id === id);

// The posts of a channel that did not answer, and that it did not name, were asked for on this day, in vain. One of no known channel
// is still to be looked for in the others.
const askedInVain = (deps: SyncTeamDeps, state: TeamState, channel: ChannelSummary, due: ReadonlyArray<string>): TeamState => {
  const asked = dayOfRun(deps.clock.nowIso());
  const retry = due.reduce<TeamState['retry']>((ledger, id) => {
    const attempt = ledger?.[id];
    if (attempt === undefined) return ledger;
    return recordAttempt(ledger, id, isLost(attempt) ? { ...attempt, searchRefused: { ...attempt.searchRefused, [channel.id]: asked } } : { ...attempt, asked });
  }, state.retry);
  return { ...state, retry };
};

// What the read of a channel brought, whether it was read from its start, and whether that read was refused.
type PostsRead = { readonly delta: PostsDelta; readonly whole: boolean; readonly refused?: true };

// One cut short, made for a post given up (not `owed`), says nothing of that post: the cursor stays, and a
// later day asks again.
const joined = (drained: PostsDelta, whole: PostsDelta, owed: boolean): PostsRead => {
  const posts = latestById([...drained.posts, ...whole.posts]);
  return whole.deltaLink === undefined && !owed ? { delta: { ...drained, posts }, whole: false, refused: true } : { delta: { ...whole, posts }, whole: true };
};

// The channel when its read from the start was refused. A read it owes fails it; one for a post given up
// does not, but for a sign-in that ended.
const withoutWhole = (deps: SyncTeamDeps, channel: ChannelSummary, onCursor: PostsRead, error: TeamReaderError, owed: boolean): Result<PostsRead, TeamReaderError> => {
  if (owed || error.kind === 'auth') return err(error);
  deps.logger.warn('team.posts-not-asked', { channel: channel.id, cause: error.kind });
  return ok({ ...onCursor, refused: true });
};

// A day earlier than the one the cursor was taken under: what the cursor passed over never comes back
// through it. It is read out first all the same, so a post deleted since the last run is still put
// aside, then the channel is read again from the new day for what the narrower reach passed over; a
// post already filed is left as it is. A post to ask for again (`again`) is found the same way, and when
// that read is refused, or left for the next run, the channel goes on from its cursor all the same.
const postsFor = async (
  deps: SyncTeamDeps,
  input: SyncTeamInput,
  channel: ChannelSummary,
  known: ChannelState | undefined,
  again: boolean
): Promise<Result<PostsRead, TeamReaderError>> => {
  const drained = await deps.reader.postsDelta(input.team.id, channel.id, known?.deltaLink, input.since);
  if (!drained.ok) return drained;
  const onCursor: PostsRead = { delta: drained.value, whole: known?.deltaLink === undefined };
  const owed = owesWhole(known, input.since);
  if (onCursor.whole || (!owed && !again)) return ok(onCursor);
  const whole = await tried(
    deps.lastTries,
    !owed,
    async () => deps.reader.postsDelta(input.team.id, channel.id, undefined, input.since),
    (answer) => (answer.ok ? undefined : isBusyKind(answer.error.kind)),
    true
  );
  if (whole === undefined) return ok(onCursor);
  return whole.ok ? ok(joined(drained.value, whole.value, owed)) : withoutWhole(deps, channel, onCursor, whole.error, owed);
};

// A cursor from before the rows was taken without the replies of each post, and every page it reads
// on lacks them too: the channel is read again from the start one time, with them.
const withoutReplies = (known: ChannelState | undefined): boolean => known?.deltaLink !== undefined && known.replies !== true;

const owesWhole = (known: ChannelState | undefined, since: string | undefined): boolean => widens(known?.since, since) || withoutReplies(known);

// The channel as a reader scans it, made from what the run holds. A page that will not write is logged
// and leaves the run standing: the posts themselves already landed.
const writeIndex = async (context: ChannelContext, state: TeamState): Promise<void> => {
  const { deps, channel, roots } = context;
  const path = `${roots.root}/${INDEX_FILE}`;
  const written = await deps.files.writeText(path, channelIndexPage(channel.name, roots.root, state.channels[channel.id], deps.timezone));
  if (!written.ok) deps.logger.warn('index.failed', { path, cause: written.error.kind });
};

const noAccess = (input: SyncTeamInput, carried: Progressing, channel: ChannelSummary): Progressing => {
  const note = { path: channel.name, reason: NO_ACCESS_REASON, place: channel.name, teamId: input.team.id, channelId: channel.id };
  return {
    ...carried,
    summary: { ...carried.summary, skipped: carried.summary.skipped + 1 },
    notes: { ...carried.notes, skipped: [...carried.notes.skipped, note] },
    later: [...carried.later, note],
  };
};

// A channel whose posts Graph will not list costs itself, as a post that will not render does: named
// in the report, with no cursor kept, so the next run reads it again, while the other channels land.
// Graph refuses the delta of some channels outright (`Parameter 'DeltaToken' not supported`). A
// lapsed sign-in is not such a refusal: it would fail every channel, so it ends the run.
// A 403 is a channel the person has no access to, as a private channel they are not in: left in place,
// not failed, and asked once more by the next run.
const unread = (deps: SyncTeamDeps, input: SyncTeamInput, carried: Progressing, channel: ChannelSummary, error: TeamReaderError): Result<Progressing, StepError> => {
  if (refusedAccess(error)) return ok(noAccess(input, carried, channel));
  deps.logger.warn('team.channel-unread', { channel: channel.id, cause: error.kind });
  const note = { path: channel.name, reason: `its posts could not be listed: ${error.message}`, teamId: input.team.id, channelId: channel.id };
  return ok({
    ...carried,
    summary: { ...carried.summary, failed: carried.summary.failed + 1 },
    notes: { ...carried.notes, failed: [...carried.notes.failed, note] },
    later: [...carried.later, note],
  });
};

const withRefusedPart = (carried: Progressing, channel: ChannelSummary, error: TeamReaderError): Progressing => {
  const { status } = { status: undefined, ...error };
  return { ...carried, refusedParts: [...(carried.refusedParts ?? []), { id: channel.id, status, message: error.message }] };
};

const syncChannel = async (deps: SyncTeamDeps, input: SyncTeamInput, carried: Progressing, channel: ChannelSummary): Promise<Result<Progressing, StepError>> => {
  const context: ChannelContext = { deps, input, channel, roots: channelRoots(deps, input.team, channel) };
  const { own, lost } = duePosts(deps, carried.state, channel);
  const read = await postsFor(deps, input, channel, carried.state.channels[channel.id], own.length + lost.length > 0);
  if (!read.ok) return read.error.kind === 'auth' ? refusedStep('postsDelta', read.error) : unread(deps, input, withRefusedPart(carried, channel, read.error), channel, read.error);
  const known =
    read.value.refused === true
      ? {
          ...carried,
          state: askedInVain(
            deps,
            carried.state,
            channel,
            [...own, ...lost].filter((id) => !isNamed(read.value.delta, id))
          ),
        }
      : carried;
  return filePosts(context, known, read.value, { own, lost });
};

type GonePost = { readonly id: string; readonly record: PostRecord };

// What the question for one post came to: `gone` with the moment Teams gives, or `doubt`, what to keep of a
// post that Microsoft did not answer for. Neither is a post that is there, or one it will not speak of.
type Settled = { readonly gone?: GonePost & { readonly when: string | undefined }; readonly doubt?: Done & { readonly id: string } };

// Microsoft did not answer for the post: it stays, named, and a later run asks for it again by its id.
const notAnswered = (context: ChannelContext, known: Attempt | undefined, { id, record }: GonePost, version: string, reason: string): Done & { readonly id: string } => {
  const name = reportName(context.channel, record.title);
  const attempt = { ...nextAttempt(known, version, name, reason, dayOfRun(context.deps.clock.nowIso())), place: context.channel.id };
  return {
    id,
    apply: (carried) => ({ ...carried, retry: recordAttempt(carried.retry, id, attempt) }),
    counted: { failed: 1 },
    notes: isGivenUp(attempt, version) ? {} : { failed: [{ path: name, reason }] },
  };
};

const settleOne = async (context: ChannelContext, state: TeamState, { id, record }: GonePost): Promise<Settled> => {
  const { deps, channel, input } = context;
  const known = state.retry?.[id];
  const version = known?.version ?? record.lastModified;
  if (isLeftAlone(known, version, dayOfRun(deps.clock.nowIso()))) return {};
  const answer = await tried(
    deps.lastTries,
    isGivenUp(known, version),
    async () => deps.reader.postDeleted(input.team.id, channel.id, id),
    (said) => !said.ok && isBusyKind(said.error.kind)
  );
  if (answer === undefined) return { doubt: { ...NOT_ASKED, id } };
  if (answer.ok) return answer.value === undefined ? {} : { gone: { id, record, when: answer.value } };
  if (notFound(answer.error)) return { gone: { id, record, when: undefined } };
  deps.logger.warn('post.not-named', { post: id, cause: answer.error.kind });
  if (answer.error.kind === 'permanent') return {};
  return { doubt: notAnswered(context, known, { id, record }, version, answer.error.message) };
};

// Only a read of the channel from its start that went on to its closing cursor says that a post is not there.
const readToTheEnd = ({ delta, whole }: PostsRead): boolean => whole && delta.deltaLink !== undefined;

// The posts in the copy that a whole read of the channel, followed to the cursor that closes it, did not
// name. That alone does not say that a post is gone, so each is asked for by its id before it moves.
const settleUnnamed = async (context: ChannelContext, state: TeamState, delta: PostsDelta, whole: boolean): Promise<ReadonlyArray<Settled>> => {
  const { deps, channel, input } = context;
  if (!whole) return [];
  const settled: Settled[] = [];
  for (const post of unnamedPosts(state, channel.id, delta.posts, deps.clock.nowIso(), input.since)) settled.push(await settleOne(context, state, post));
  return settled;
};

// One the read from the start no longer brings, gone or out of reach, has nothing left to ask for, but for one
// that Microsoft did not answer for.
const broughtNoMore = (own: ReadonlyArray<string>, write: ReadonlyArray<ChannelPost>, doubts: ReadonlyArray<{ readonly id: string }>): ReadonlyArray<string> => {
  const open = new Set([...write, ...doubts].map(({ id }) => id));
  return own.filter((id) => !open.has(id));
};

// What the read of the channel brought, on disk and in the state. `due` are the posts asked for again.
const filePosts = async (context: ChannelContext, carried: Progressing, read: PostsRead, due: DuePosts): Promise<Result<Progressing, StepError>> => {
  const { deps, input, channel } = context;
  const { delta } = read;
  const whole = readToTheEnd(read);
  const work = channelWork(carried.state, channel.id, delta.posts, input.since, dayOfRun(deps.clock.nowIso()));
  if (input.dryRun) return ok({ ...carried, summary: { ...carried.summary, queued: carried.summary.queued + work.write.length } });
  deps.progress.start(work.write.length, `${input.team.name} / ${channel.name}`);
  const posts = lastTriesLast(work.write, (post) => lastAsked(carried.state.retry?.[post.id], post.lastModified));
  const written = await writePosts(context, carried, planPostFiles(context.roots.root, posts, carried.state, channel.id, context.deps.pathBudget, context.deps.timezone));
  deps.progress.done();
  if (!written.ok) return written;
  const settled = await settleUnnamed(context, carried.state, delta, whole);
  const doubts = settled.flatMap(({ doubt }) => doubt ?? []);
  const missed = settled.flatMap(({ gone }) => gone ?? []);
  const deleted = [...work.archive.map((entry) => ({ ...entry, when: delta.posts.find((post) => post.id === entry.id)?.lastModified })), ...missed];
  const gone = await Promise.all(deleted.map((entry) => archiveGone(context, entry, entry.when)));
  const goneRows = await recordRows(
    input.recordChanges,
    gone.flatMap((done) => done.changes)
  );
  if (!goneRows.ok) return err(goneRows.error);
  const forgotten = whole ? broughtNoMore(due.own, work.write, doubts) : [];
  const folded = fold(forgetting(fold(written.value, gone), delta.posts, forgotten), doubts);
  const searched = whole ? searchedFor(folded.state, channel, due.lost, delta.posts) : folded.state;
  const done = { ...folded, state: withMarks(searched, channel.id, delta.posts) };
  await writeIndex(context, done.state);
  return ok({ ...done, state: withChannelCursor(done.state, channel.id, channel.name, cursorAfter(carried, done, delta.deltaLink), input.since) });
};

// A post of no known channel is gone when each channel of the team in this copy was searched, in this run or
// in one before. A run can take a part of them, and one that gives no access now can give it back.
const withoutLost = (done: Progressing): Progressing => {
  const channels = Object.keys(done.state.channels);
  const gone = Object.entries(done.state.retry ?? {}).filter(([, attempt]) => isLost(attempt) && channels.every((id) => attempt.searched?.includes(id) === true));
  return {
    ...done,
    state: {
      ...done.state,
      retry: forgetAttempts(
        done.state.retry,
        gone.map(([id]) => id)
      ),
    },
  };
};

const syncChannels = async (deps: SyncTeamDeps, input: SyncTeamInput, state: TeamState): Promise<Result<Progressing, StepError>> => {
  let progressing: Progressing = { summary: EMPTY, notes: NO_NOTES, later: [], state, before: state.retry };
  for (const channel of inTurn(deps, state, input.channels)) {
    const synced = await syncChannel(deps, input, progressing, channel);
    if (!synced.ok) return synced;
    progressing = synced.value;
    // The next channel can stop the run, and a channel that was not read saves nothing.
    const recorded = await recordSoFar(input, progressing);
    if (!recorded.ok) return recorded;
  }
  return ok(withoutLost(progressing));
};

// A day given by hand before the one a chosen channel was read under gets the old posts again: the mark
// of the last prune goes, for the whole team.
const withinReach = (state: TeamState, input: SyncTeamInput): TeamState =>
  reachingBack(state, Object.fromEntries(input.channels.map(({ id }) => [id, state.channels[id]?.since])), input.since);

export const createSyncTeam =
  (run: SyncTeamDeps): SyncTeam =>
  async (input) => {
    if (input.channels.length === 0) return failed('sync', 'no-channel', `no channel chosen for ${input.team.name}`);
    const held = await loadState(run, input.team);
    if (!held.ok) return held;
    const loaded = withinReach(held.value, input);
    const deps: SyncTeamDeps = { ...run, lastRun: loaded.lastRun };
    const done = await syncChannels(deps, input, { ...loaded, version: TEAM_STATE_VERSION });
    if (!done.ok) return done;
    if (input.dryRun) return ok({ id: input.team.id, kind: KIND, source: input.team.name, summary: done.value.summary, notes: NO_NOTES });
    // Saved once at the end as well as per window, so a run that found nothing to write still
    // stamps its own file rather than carrying the date of the last run that found work.
    const saved = await save(deps, input, done.value);
    if (!saved.ok) return saved;
    const after = done.value.state.retry;
    const notes = withGaveUp({ ...done.value.notes, givenUp: givenUpNotes(after) }, gaveUpNotes(loaded.retry, after));
    await writeReport(deps, input, teamRoot(deps.kbRoot, input.team), input.team.name, done.value.summary, notes);
    const { refusedParts } = done.value;
    return ok({ id: input.team.id, kind: KIND, source: input.team.name, summary: done.value.summary, notes, ...(refusedParts === undefined ? {} : { refusedParts }) });
  };
