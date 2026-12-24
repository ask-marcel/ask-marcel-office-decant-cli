import type { Change } from './change-row.ts';
import { relativeTo } from './index-page.ts';
import type { PruneUnit } from './prune-mail.ts';
import { keepKey } from './prune-rule.ts';
import type { UnitFacts } from './prune-rule.ts';
import type { PostRecord, TeamState } from './team-state.ts';

// Where a team is: the knowledge base, the name its rows go by, and the id of the team.
export type TeamPlace = { readonly kbRoot: string; readonly source: string; readonly teamId: string };

// A post is never live: it is aged by its last activity, the time the sync writes its note at, which a
// reply or an edit moves. A post owed another try has a reply or an edit that its record does not know, so
// it stays.
const factsOf = (state: TeamState, place: TeamPlace, postId: string, record: PostRecord): UnitFacts => {
  const key = keepKey('team', place.source, postId);
  if (state.retry?.[postId] !== undefined) return { key, unknown: 'state not known' };
  return record.lastModified.length > 0 ? { key, age: record.lastModified } : { key };
};

// The row of a pruned post, keyed as the rows of the sync are: by the id of the root post.
const rowOf = (place: TeamPlace, channelId: string, postId: string, note: string): Change => ({
  sourceKind: 'team',
  source: place.source,
  key: postId,
  kind: 'pruned',
  what: [],
  who: 'unknown',
  path: note,
  teamId: place.teamId,
  channelId,
});

// Every post of every channel of the team as a unit: its note is its one file.
export const teamUnits = (state: TeamState, place: TeamPlace): ReadonlyArray<PruneUnit> =>
  Object.entries(state.channels).flatMap(([channelId, channel]) =>
    Object.entries(channel.posts).map(([postId, record]) => {
      const note = relativeTo(place.kbRoot, record.file);
      return { facts: factsOf(state, place, postId, record), note, files: [record.file], row: rowOf(place, channelId, postId, note), ageLabel: 'last activity' };
    })
  );

// The state without the pruned posts, found by their notes.
export const withoutPosts = (state: TeamState, pruned: ReadonlyArray<PruneUnit>): TeamState => {
  const gone = new Set(pruned.flatMap((unit) => unit.files));
  const channels = Object.entries(state.channels).map(([channelId, channel]) => [
    channelId,
    { ...channel, posts: Object.fromEntries(Object.entries(channel.posts).filter(([, record]) => !gone.has(record.file))) },
  ]);
  return { ...state, channels: Object.fromEntries(channels) };
};
