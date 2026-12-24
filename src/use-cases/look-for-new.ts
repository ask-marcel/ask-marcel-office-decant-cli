import { addressKindOf } from '../domain/address-kind.ts';
import { NEW_SOURCES_FILE, NOTHING_SEEN, isLookDue, nextLookAfter, parseNewSources, scopeOf, serializeNewSources } from '../domain/new-sources.ts';
import type { NewSources, SourceParent } from '../domain/new-sources.ts';
import { afterLook, heldSources } from '../domain/new-sources-look.ts';
import type { HeldSources, Listing, Look } from '../domain/new-sources-look.ts';
import { ok } from '../domain/result.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { inPool } from './in-pool.ts';
import { createLimitedLook } from './limited-look.ts';
import type { Ask } from './limited-look.ts';
import { isStoreReadable } from './list-synced-sources.ts';
import type { ListSyncedSources } from './list-synced-sources.ts';
import { createOpenGroups, listingOf } from './open-groups.ts';
import type { Listed, OpenGroups } from './open-groups.ts';
import type { Clock } from './ports/clock.ts';
import type { DriveSummary } from './ports/drive-reader.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { OpenSourcesReader } from './ports/open-sources-reader.ts';
import type { ChannelSummary, TeamSummary } from './ports/team-reader.ts';
import type { Wait } from './ports/wait.ts';

export type LookForNewDeps = {
  readonly reader: OpenSourcesReader;
  readonly files: Files;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly wait: Wait;
  readonly kbRoot: string;
  readonly listSyncedSources: ListSyncedSources;
  // The libraries and the channels that the knowledge base holds of one site and of one team.
  readonly savedDrives: (site: { readonly id: string; readonly name: string; readonly webUrl: string }) => Promise<ReadonlyArray<DriveSummary>>;
  readonly savedChannels: (team: TeamSummary) => Promise<ReadonlyArray<ChannelSummary>>;
};

// What a look saw, before it is written. `before` is the file that the look started from.
export type Seen = { readonly before: NewSources; readonly look: Look; readonly heldSiteUrls: ReadonlyArray<string> };

// A look has two parts, because Microsoft can take minutes to answer, and no other run can write in that time when the
// look holds the knowledge base. It copies nothing, and what fails in it is logged and does not fail the run.
export type LookForNew = {
  // Asks Microsoft when a look is due, and writes nothing. Nothing when there is nothing to keep.
  readonly ask: (input: { readonly concurrency: number }) => Promise<Seen | undefined>;
  // Writes what the look saw, for the one process that holds the knowledge base. Answers with what the file then says.
  readonly keep: (seen: Seen) => Promise<NewSources | undefined>;
};

type FileDeps = Pick<LookForNewDeps, 'files' | 'logger' | 'kbRoot'>;

const pathIn = (kbRoot: string): string => `${kbRoot}/${NEW_SOURCES_FILE}`;

// `closed`: the file is there, and this program must not write it again.
type Kept = NewSources | 'none' | 'closed';

const keptIn = async ({ files, logger, kbRoot }: FileDeps): Promise<Kept> => {
  const text = await files.readText(pathIn(kbRoot));
  if (!text.ok && text.error.kind === 'not-found') return 'none';
  const parsed = text.ok ? parseNewSources(text.value) : text;
  if (parsed.ok) return parsed.value;
  logger.warn('new-sources.unreadable', { cause: parsed.error.kind });
  return parsed.error.kind === 'damaged' ? 'none' : 'closed';
};

// What the last look found, for the report of a run that does not look.
export const readNewSources = async (deps: FileDeps): Promise<NewSources | undefined> => {
  const kept = await keptIn(deps);
  return typeof kept === 'string' ? undefined : kept;
};

type Store = {
  readonly keys: ReadonlyArray<{ readonly kind: string; readonly id: string }>;
  readonly siteUrls: ReadonlyArray<string>;
  readonly teams: ReadonlyArray<SyncedSource>;
  readonly sites: ReadonlyArray<SyncedSource>;
};

// A Loop workspace and a OneDrive are sites too, and have one library and no notebook of their own.
const isTeamSite = ({ kind, webUrl }: SyncedSource): boolean => kind === 'site' && addressKindOf(webUrl ?? '') === 'site';

// Nothing for a knowledge base that cannot be read: each source in it would pass for one that is not copied.
const storeOf = async (deps: LookForNewDeps): Promise<Store | undefined> => {
  if (!(await isStoreReadable(deps))) {
    deps.logger.warn('new-sources.store-unreadable');
    return undefined;
  }
  const known = await deps.listSyncedSources();
  const sources = known.ok ? known.value : [];
  const teams = sources.filter(({ kind }) => kind === 'team');
  const sites = sources.filter(isTeamSite);
  const channels = await Promise.all(teams.map(async (team) => deps.savedChannels(team)));
  const drives = await Promise.all(sites.map(async (site) => deps.savedDrives({ id: site.id, name: site.name, webUrl: site.webUrl ?? '' })));
  const parts = [...channels.flat().map(({ id }) => ({ kind: 'channel', id })), ...drives.flat().map(({ id }) => ({ kind: 'library', id }))];
  const siteUrls = sites.flatMap(({ webUrl }) => webUrl ?? []);
  return { keys: [...sources, ...parts], siteUrls, teams, sites };
};

type Asked = Pick<Listing, 'kind' | 'parent'> & { readonly list: () => Promise<Exclude<Listed, undefined>> };

type Asking = { readonly ask: Ask; readonly concurrency: number };

// The one that waits longest for an answer goes first, so what the limit of one look cuts off comes first in the next.
const inTurn = (asked: ReadonlyArray<Asked>, { answered }: NewSources): ReadonlyArray<Asked> => {
  const last = ({ kind, parent }: Asked): string => answered[scopeOf(kind, parent)] ?? '';
  return asked.toSorted((a, b) => last(a).localeCompare(last(b)));
};

const askEach = async (deps: LookForNewDeps, { ask, concurrency }: Asking, asked: ReadonlyArray<Asked>, before: NewSources): Promise<ReadonlyArray<Listing>> => {
  const listings = new Map<Asked, Listing>();
  await inPool(
    inTurn(asked, before),
    concurrency,
    async (one) => ask(one.list),
    async (one, listed) => {
      listings.set(one, listingOf(deps.logger, one, listed));
      return true;
    }
  );
  return asked.flatMap((one) => listings.get(one) ?? []);
};

const parentOf = (kind: SourceParent['kind'], { id, name }: { readonly id: string; readonly name: string }): SourceParent => ({ kind, id, name });

const inTheStore = ({ reader }: LookForNewDeps, { teams, sites }: Store): ReadonlyArray<Asked> => [
  ...teams.map((team): Asked => ({ kind: 'channel', parent: parentOf('team', team), list: async () => reader.channels(team.id) })),
  ...sites.map((site): Asked => ({ kind: 'library', parent: parentOf('site', site), list: async () => reader.libraries(site.id) })),
  { kind: 'notebook', list: async () => reader.notebooks() },
  ...sites.map((site): Asked => ({ kind: 'notebook', parent: parentOf('site', site), list: async () => reader.notebooks(site.id) })),
];

// The plans shared with the person can hold the ones of a group, which the listing of that group gives.
const ownPlans = async (reader: OpenSourcesReader, groupIds: ReadonlySet<string>): ReturnType<Asked['list']> => {
  const plans = await reader.plans();
  return plans.ok ? ok(plans.value.filter(({ groupId }) => !groupIds.has(groupId))) : plans;
};

type Plans = { readonly asked: ReadonlyArray<Asked>; readonly left: ReadonlyArray<Listing> };

// The plans of a group that waits for the next look wait with it: asked now, they would pass for plans left out before.
// Nobody asks for the plans of a team or a group that the person does not want, unless it is copied all the same.
const plansOf = ({ reader }: LookForNewDeps, { members, isUnplaced }: Pick<OpenGroups, 'members' | 'isUnplaced'>, before: NewSources, held: HeldSources): Plans => {
  if (members === undefined) return { asked: [], left: [{ kind: 'plan' }] };
  const refused = new Set(before.never.map(({ id }) => id));
  const wanted = members.filter(({ id }) => !refused.has(id) || held.keys.has(`team:${id}`) || held.keys.has(`group:${id}`));
  const isAsked = (parent: SourceParent): boolean => !isUnplaced(parent.id) || before.answered[scopeOf('plan', parent)] !== undefined;
  const groupIds = new Set(members.map(({ id }) => id));
  const own: Asked = { kind: 'plan', list: async () => ownPlans(reader, groupIds) };
  const ofGroups = wanted.filter(isAsked).map((parent): Asked => ({ kind: 'plan', parent, list: async () => reader.plans(parent.id) }));
  return { asked: [own, ...ofGroups], left: wanted.filter((parent) => !isAsked(parent)).map((parent) => ({ kind: 'plan', parent })) };
};

const see = async (deps: LookForNewDeps, before: NewSources, store: Store, concurrency: number): Promise<Seen> => {
  const at = deps.clock.nowIso();
  const { ask, isWhole } = createLimitedLook(deps.wait);
  const held = heldSources(store.keys, store.siteUrls);
  const { listings, waiting, ownedSites, addresses, heldSiteUrls, ...groups } = await createOpenGroups(deps, { ask, concurrency })(before, held);
  const plans = plansOf(deps, groups, before, held);
  const others = await askEach(deps, { ask, concurrency }, [...plans.asked, ...inTheStore(deps, store)], before);
  if (!isWhole()) deps.logger.warn('new-sources.cut-short', { unanswered: others.filter(({ found, isRefused }) => found === undefined && isRefused !== true).length });
  return { before, heldSiteUrls, look: { at, listings: [...listings, ...plans.left, ...others], waiting, ownedSites, addresses, isWhole: isWhole() } };
};

// A look with no answer at all changes only the time of the next one.
const outcomeOf = (before: NewSources, look: Look, held: HeldSources): NewSources =>
  look.listings.some(({ found }) => found !== undefined) ? afterLook(before, look, held) : { ...before, nextLookAt: nextLookAfter(look.at, false) };

export const createLookForNew = (deps: LookForNewDeps): LookForNew => ({
  ask: async ({ concurrency }) => {
    const kept = await keptIn(deps);
    if (kept === 'closed') return undefined;
    const before = kept === 'none' ? NOTHING_SEEN : kept;
    if (!isLookDue(before.nextLookAt, deps.clock.nowIso())) return undefined;
    const store = await storeOf(deps);
    return store === undefined ? undefined : see(deps, before, store, concurrency);
  },
  keep: async ({ before, look, heldSiteUrls }) => {
    // Read again: the person can have refused a source since then, and another run can have copied one or looked too.
    const kept = await keptIn(deps);
    if (kept === 'closed') return undefined;
    const now = kept === 'none' ? NOTHING_SEEN : kept;
    const store = now.nextLookAt === before.nextLookAt ? await storeOf(deps) : undefined;
    if (store === undefined) return now;
    const after = outcomeOf(now, look, heldSources(store.keys, [...store.siteUrls, ...heldSiteUrls]));
    const written = await deps.files.writeText(pathIn(deps.kbRoot), serializeNewSources(after));
    if (written.ok) return after;
    // Not said either: the next run looks again and finds the same.
    deps.logger.warn('new-sources.unwritten', { cause: written.error.kind });
    return now;
  },
});
