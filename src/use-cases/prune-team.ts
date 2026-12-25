import { channelIndexPage } from '../domain/channel-index.ts';
import { INDEX_FILE } from '../domain/index-page.ts';
import { safeSegment } from '../domain/kb-path.ts';
import type { PruneUnit } from '../domain/prune-mail.ts';
import { partsOf, withPruneMark, withReachNoted } from '../domain/prune-mark.ts';
import { teamUnits, withoutPosts } from '../domain/prune-team.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { parseTeamState, serializeTeamState } from '../domain/team-state.ts';
import type { TeamState } from '../domain/team-state.ts';
import type { SourcePruneDeps } from './prune-mailbox.ts';
import { readState, rootHeld, saveState } from './prune-mailbox.ts';
import type { SourcePrune } from './prune-steps.ts';
import type { TaskPruneDeps } from './prune-tasks.ts';
import { TEAM_STATE_FILE } from './sync-team.ts';

// The page of each channel that lost a post, drawn again from the posts left, as the sync draws it.
const writeChannelPages = async (deps: SourcePruneDeps, root: string, state: TeamState, pruned: ReadonlyArray<PruneUnit>): Promise<void> => {
  const touched = new Set(pruned.map((unit) => unit.row.channelId));
  for (const [channelId, channel] of Object.entries(state.channels)) {
    if (!touched.has(channelId)) continue;
    const channelRoot = `${root}/${safeSegment(channel.name)}`;
    const written = await deps.files.writeText(`${channelRoot}/${INDEX_FILE}`, channelIndexPage(channel.name, channelRoot, channel, deps.timezone));
    if (!written.ok) deps.logger.warn('index.failed', { path: `${channelRoot}/${INDEX_FILE}`, cause: written.error.kind });
  }
};

const teamPrune = async (deps: SourcePruneDeps, source: SyncedSource, limit: string): Promise<ReadonlyArray<SourcePrune>> => {
  const root = await rootHeld(deps, source, 'team');
  const path = `${root}/${TEAM_STATE_FILE}`;
  const loaded = await readState(deps, path, parseTeamState);
  if (loaded === undefined) return [];
  let current = loaded;
  return [
    {
      name: source.name,
      root,
      units: teamUnits(loaded, {
        kbRoot: deps.kbRoot,
        source: source.name,
        teamId: source.id,
      }),
      owed: loaded.pruneOwed ?? [],
      holds: (file) => Object.values(current.channels).some((channel) => Object.values(channel.posts).some((record) => record.file === file)),
      commit: async (pruned, owed) => {
        current = withPruneMark(withReachNoted(withoutPosts(current, pruned), partsOf(current.channels), deps.reach), limit, owed);
        return saveState(deps.files, path, serializeTeamState(current));
      },
      indexes: async (pruned) => writeChannelPages(deps, root, current, pruned),
    },
  ];
};

// Every team of the knowledge base.
export const teamPrunes = async (deps: TaskPruneDeps, limit: string): Promise<ReadonlyArray<SourcePrune>> => {
  const listed = await deps.sources();
  const teams = listed.ok ? listed.value.filter((source) => source.kind === 'team') : [];
  return (await Promise.all(teams.map(async (source) => teamPrune(deps, source, limit)))).flat();
};
