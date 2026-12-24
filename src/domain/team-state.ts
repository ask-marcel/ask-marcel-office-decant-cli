import type { ChannelPost, PostMessage } from './channel-post.ts';
import { postTitle } from './channel-post.ts';
import { CATEGORY_FOLDER } from './kb-category.ts';
import { freePath, safeRelPath, safeSegment } from './kb-path.ts';
import type { SafeRelPath } from './kb-path.ts';
import { datedRoot } from './output-paths.ts';
import { pruneMarkOf, prunedAway } from './prune-mark.ts';
import type { PruneMark } from './prune-mark.ts';
import type { Result } from './result.ts';
import { err, ok } from './result.ts';
import { isBefore } from './sync-window.ts';
import { compareText } from './utilities/compare-text.ts';
import { isLeftAlone, parseAttempts } from './retry-ledger.ts';
import { UNDATED_DAY, dayIn } from './zoned-day.ts';
import type { Attempts } from './retry-ledger.ts';

export const TEAM_STATE_VERSION = 1;

export const teamRootName = (name: string): SafeRelPath => safeRelPath([CATEGORY_FOLDER.team, name]);

// One post already written, and where. `lastModified` is what a later run compares against, since a
// reply moves it as surely as an edit does; `file` is what moves aside when the post is refiled
// under a later day or deleted; `title` is what is left to call it by once the channel has dropped it.
// `from` is who wrote the post, which the channel page lists it by. Absent from a post written before it
// was kept, until the post changes. `messages` is a mark of the root and of each reply, by id, which
// the rows of the change file compare: `deleted`, or the time of the last edit (empty when never).
// Absent from a post written before the rows, until a delta with the replies reads it.
export type PostRecord = {
  readonly file: string;
  readonly lastModified: string;
  readonly title: string;
  readonly from?: string;
  readonly messages?: Readonly<Record<string, string>>;
};

export const DELETED = 'deleted';

// The mark of each message of a post, by its id.
export const messageMarks = (messages: ReadonlyArray<PostMessage>): Readonly<Record<string, string>> =>
  Object.fromEntries(messages.map((message) => [message.id, message.deleted ? DELETED : message.edited]));

// A channel is to a team what a library is to a site: it holds its own cursor and its own posts,
// and a team's state is the set of them. The name is kept so `update` can refresh a channel without
// listing the team's channels again. `since` is the day the cursor was taken reaching back to,
// absent when it reached everything: a run reaching further back reads the channel from the start.
// `replies` says the cursor was taken with the replies of each post: a cursor from before the rows was
// not, and the channel is read again from the start one time.
export type ChannelState = {
  readonly name: string;
  readonly deltaLink?: string;
  readonly since?: string;
  readonly replies?: boolean;
  readonly posts: Readonly<Record<string, PostRecord>>;
};

export type TeamState = {
  readonly version: typeof TEAM_STATE_VERSION;
  readonly source: { readonly kind: 'team'; readonly id: string; readonly name: string };
  readonly lastRun: string;
  readonly channels: Readonly<Record<string, ChannelState>>;
  // The posts that would not render, by post id, three runs at most on the same version.
  readonly retry?: Attempts;
} & PruneMark;

export type TeamStateError = { readonly kind: 'malformed'; readonly message: string };

export const emptyTeamState = (id: string, name: string): TeamState => ({ version: TEAM_STATE_VERSION, source: { kind: 'team', id, name }, lastRun: '', channels: {} });

export const serializeTeamState = (state: TeamState): string => `${JSON.stringify(state, undefined, 2)}\n`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const readString = (record: Record<string, unknown>, key: string): string | undefined => {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
};

const recordsOf = <T>(raw: unknown, parse: (entry: Record<string, unknown>) => T): Readonly<Record<string, T>> => {
  if (!isRecord(raw)) return {};
  return Object.fromEntries(Object.entries(raw).flatMap(([key, entry]) => (isRecord(entry) ? [[key, parse(entry)] as const] : [])));
};

const marksOf = (raw: unknown): Pick<PostRecord, 'messages'> =>
  isRecord(raw) ? { messages: Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) } : {};

const postOf = (entry: Record<string, unknown>): PostRecord => ({
  file: readString(entry, 'file') ?? '',
  lastModified: readString(entry, 'lastModified') ?? '',
  title: readString(entry, 'title') ?? '',
  from: readString(entry, 'from'),
  ...marksOf(entry['messages']),
});

const channelOf = (entry: Record<string, unknown>): ChannelState => {
  const deltaLink = readString(entry, 'deltaLink');
  return {
    name: readString(entry, 'name') ?? '',
    ...(deltaLink === undefined ? {} : { deltaLink }),
    since: readString(entry, 'since'),
    ...(entry['replies'] === true ? { replies: true } : {}),
    posts: recordsOf(entry['posts'], postOf),
  };
};

export const parseTeamState = (raw: unknown): Result<TeamState, TeamStateError> => {
  if (!isRecord(raw)) return err({ kind: 'malformed', message: 'state is not an object' });
  const source = raw['source'];
  if (!isRecord(source) || readString(source, 'kind') !== 'team') return err({ kind: 'malformed', message: 'state is not a team' });
  if (raw['version'] !== TEAM_STATE_VERSION) return err({ kind: 'malformed', message: `state is version ${String(raw['version'])}, not ${TEAM_STATE_VERSION}` });
  return ok({
    version: TEAM_STATE_VERSION,
    source: { kind: 'team', id: readString(source, 'id') ?? '', name: readString(source, 'name') ?? '' },
    lastRun: readString(raw, 'lastRun') ?? '',
    channels: recordsOf(raw['channels'], channelOf),
    retry: parseAttempts(raw['retry']),
    ...pruneMarkOf(raw),
  });
};

const channelIn = (state: TeamState, channelId: string, name: string): ChannelState => state.channels[channelId] ?? { name, posts: {} };

const withChannel = (state: TeamState, channelId: string, channel: ChannelState): TeamState => ({ ...state, channels: { ...state.channels, [channelId]: channel } });

// The day a cursor was taken reaching back to moves with it, and stays behind with it: no day means
// it reached everything. Each cursor is taken with the replies. A channel with no cursor yet keeps the day
// of its last read, which says what a prune mark was made under.
export const withChannelCursor = (state: TeamState, channelId: string, name: string, deltaLink: string | undefined, since?: string): TeamState =>
  withChannel(state, channelId, { ...channelIn(state, channelId, name), name, ...cursorParts(state.channels[channelId], deltaLink, since) });

const cursorParts = (known: ChannelState | undefined, deltaLink: string | undefined, since: string | undefined): Partial<ChannelState> => {
  if (deltaLink !== undefined) return { deltaLink, since, replies: true };
  return known?.deltaLink === undefined ? { since } : {};
};

// The marks of the posts that the delta gave again with the same change time, kept for a post on
// record that has none: its note stays as it is, and its next change gives a row with ids.
export const withMarks = (state: TeamState, channelId: string, posts: ReadonlyArray<ChannelPost>): TeamState =>
  posts.reduce((carried, post) => {
    const channel = carried.channels[channelId];
    const record = channel?.posts[post.id];
    if (channel === undefined || record === undefined || post.messages === undefined || record.lastModified !== post.lastModified) return carried;
    return withChannel(carried, channelId, { ...channel, posts: { ...channel.posts, [post.id]: { ...record, messages: messageMarks(post.messages) } } });
  }, state);

export const withPost = (state: TeamState, channelId: string, name: string, postId: string, record: PostRecord): TeamState => {
  const channel = channelIn(state, channelId, name);
  return withChannel(state, channelId, { ...channel, posts: { ...channel.posts, [postId]: record } });
};

export const withoutPost = (state: TeamState, channelId: string, postId: string): TeamState => {
  const channel = state.channels[channelId];
  if (channel === undefined) return state;
  return withChannel(state, channelId, { ...channel, posts: Object.fromEntries(Object.entries(channel.posts).filter(([id]) => id !== postId)) });
};

export type ChannelWork = { readonly write: ReadonlyArray<ChannelPost>; readonly archive: ReadonlyArray<{ readonly id: string; readonly record: PostRecord }> };

// What a channel's delta page owes. A deleted post is put aside if it was ever written and is
// nothing otherwise; a post the ledger holds at the same `lastModified` is skipped, which is what
// makes re-reading a delta after a stopped run cost nothing; the rest is written, oldest change
// first so a stopped run leaves a prefix. A post last changed before the day is left out, and so is a
// post that a prune deleted and that nothing changed since.
export const channelWork = (state: TeamState, channelId: string, posts: ReadonlyArray<ChannelPost>, since?: string, today?: string): ChannelWork => {
  const known = state.channels[channelId]?.posts ?? {};
  const archive = posts.flatMap((post) => {
    const record = known[post.id];
    return post.deleted && record !== undefined ? [{ id: post.id, record }] : [];
  });
  const write = posts
    .filter(
      (post) =>
        !post.deleted &&
        known[post.id]?.lastModified !== post.lastModified &&
        !isBefore(post.lastModified, since) &&
        !isLeftAlone(state.retry?.[post.id], post.lastModified, today) &&
        !(known[post.id] === undefined && prunedAway(state.prunedBefore, post.lastModified, false))
    )
    .sort((left, right) => compareText(left.lastModified, right.lastModified));
  return { write, archive };
};

// How far back a read of a channel from its start goes: Teams gives the messages of the last eight months.
const REACH_MONTHS = 8;

const reachOf = (nowIso: string, since: string | undefined): string => {
  const back = new Date(nowIso);
  back.setUTCMonth(back.getUTCMonth() - REACH_MONTHS);
  const teams = back.toISOString();
  return since !== undefined && teams < since ? since : teams;
};

// The posts of a channel that its read from the start should have named and did not. A post that was deleted
// before the channel had a cursor is one: no later read names it.
export const unnamedPosts = (
  state: TeamState,
  channelId: string,
  posts: ReadonlyArray<ChannelPost>,
  nowIso: string,
  since?: string
): ReadonlyArray<{ readonly id: string; readonly record: PostRecord }> => {
  const named = new Set(posts.map((post) => post.id));
  const reach = reachOf(nowIso, since);
  return Object.entries(state.channels[channelId]?.posts ?? {}).flatMap(([id, record]) => (named.has(id) || isBefore(record.lastModified, reach) ? [] : [{ id, record }]));
};

export type PlannedPost = { readonly post: ChannelPost; readonly file: string };

// The day a post was first posted where the knowledge base counts its days, as mail, the calendar and
// To Do count theirs; none for a post that gave no time, which goes under `undated/`.
const postedDay = (instantIso: string, zone: string): string => {
  const day = dayIn(instantIso, zone);
  return day === UNDATED_DAY ? '' : day;
};

const MARKDOWN = '.md';

// Where each post about to be written goes, settled before any is written. A post is filed under the
// day it was first posted, which no reply moves, so a link into it keeps working. Two posts can carry
// the same subject on the same day; the second takes a suffix from its own id, as a document sharing
// a name in one library does. A path another post's record holds is taken, even
// when that post is rewritten this run too: its file is put aside only once its own write lands,
// which can come after a namesake's write to the same path. A post's own copy never stands in its way.
export const planPostFiles = (
  channelRoot: string,
  posts: ReadonlyArray<ChannelPost>,
  state: TeamState,
  channelId: string,
  budget?: number,
  zone = 'UTC'
): ReadonlyArray<PlannedPost> => {
  const known = state.channels[channelId]?.posts ?? {};
  const taken = new Set(Object.values(known).map((record) => record.file));
  const planned: PlannedPost[] = [];
  for (const post of posts) {
    const file = freePath(datedRoot(channelRoot, postedDay(post.created, zone)), `${safeSegment(postTitle(post))}${MARKDOWN}`, post.id, taken, known[post.id]?.file, budget);
    taken.add(file);
    planned.push({ post, file });
  }
  return planned;
};
