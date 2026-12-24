import { addressKindOf } from '../domain/address-kind.ts';
import type { NewSources, OpenSource, SeenSource, SourceParent } from '../domain/new-sources.ts';
import { isUnseen } from '../domain/new-sources-look.ts';
import type { HeldSources, Listing } from '../domain/new-sources-look.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { comparableUrl } from '../domain/shared-site.ts';
import { inPool } from './in-pool.ts';
import type { Ask } from './limited-look.ts';
import type { Logger } from './ports/logger.ts';
import type { OpenItem, OpenSite, OpenSourcesError, OpenSourcesReader } from './ports/open-sources-reader.ts';

// Undefined: the look ended before the answer.
export type Listed = Result<ReadonlyArray<OpenItem>, OpenSourcesError> | undefined;

export const listingOf = (logger: Logger, { kind, parent }: Pick<Listing, 'kind' | 'parent'>, listed: Listed): Listing => {
  const above = parent === undefined ? {} : { parent };
  if (listed === undefined) return { kind, ...above };
  if (listed.ok) return { kind, ...above, found: listed.value.map(({ id, name }) => ({ kind, id, name, ...above })) };
  // One group or one site that refuses does so in each look, and there is nothing to repair.
  const isRefused = parent !== undefined && listed.error.kind === 'permanent';
  logger[isRefused ? 'info' : 'warn']('new-sources.unlisted', { kind, cause: listed.error.kind });
  return { kind, ...above, ...(isRefused && { isRefused }) };
};

export type OpenGroups = {
  // The teams, the groups that are not a team, and the sites that belong to neither.
  readonly listings: ReadonlyArray<Listing>;
  // Every group, as the parent of its plans. Undefined when Graph gave no list of the groups.
  readonly members: ReadonlyArray<SourceParent> | undefined;
  // The new teams and groups whose site Graph did not say.
  readonly waiting: ReadonlyArray<SeenSource>;
  // True for a group that this look cannot place: it waits, or nobody can say if it is a team.
  readonly isUnplaced: (id: string) => boolean;
  readonly ownedSites: ReadonlyArray<SeenSource>;
  readonly addresses: NewSources['addresses'];
  // The addresses that the sites in the knowledge base have now.
  readonly heldSiteUrls: ReadonlyArray<string>;
};

type Deps = { readonly reader: Pick<OpenSourcesReader, 'teams' | 'groups' | 'sites' | 'siteUrlOf'>; readonly logger: Logger };

type Asking = { readonly ask: Ask; readonly concurrency: number };

const foundIn = ({ found }: Listing): ReadonlyArray<OpenSource> => found ?? [];

// Asked one time for each group, and kept. The site of one that is not copied yet is asked again in each look, because its
// address can change before the person says yes.
const addressesOf = async ({ reader, logger }: Deps, { ask, concurrency }: Asking, ids: ReadonlyArray<string>, before: NewSources): Promise<NewSources['addresses']> => {
  const notCopied = new Set(before.new.flatMap(({ id, siteUrl }) => (siteUrl === undefined ? [] : [id])));
  const addresses = new Map(Object.entries(before.addresses));
  const asked = ids.filter((id) => !addresses.has(id) || notCopied.has(id));
  await inPool(
    asked,
    concurrency,
    async (id) => ask(async () => reader.siteUrlOf(id)),
    async (id, answer) => {
      if (answer?.ok === true) addresses.set(id, answer.value ?? '');
      if (answer?.ok === false) logger.warn('new-sources.no-address', { cause: answer.error.kind });
      return true;
    }
  );
  return Object.fromEntries(addresses);
};

const asSite = ({ id, name, webUrl }: OpenSite): OpenSource => ({ kind: 'site', id, name, siteUrl: webUrl });

type Sites = { readonly listing: Listing; readonly owned: ReadonlyArray<OpenSource> };

// The site of a team or a group is no entry of its own. So while the site of one group is not known, no site can be told:
// it could be the one of that group. A Loop workspace and a OneDrive are sites too, and a person makes them all the time.
const sitesOf = (listing: Listing, listed: ReadonlyArray<OpenSite>, addresses: NewSources['addresses'], isEachKnown: boolean): Sites => {
  const urls = new Set(Object.values(addresses).flatMap((url) => (url === '' ? [] : [comparableUrl(url)])));
  const isOwned = ({ webUrl }: OpenSite): boolean => urls.has(comparableUrl(webUrl));
  const alone = listed.filter((site) => !isOwned(site) && addressKindOf(site.webUrl) === 'site');
  const found = listing.found === undefined || !isEachKnown ? {} : { found: alone.map(asSite) };
  return { listing: { kind: listing.kind, ...found }, owned: listed.filter(isOwned).map(asSite) };
};

const UNPLACED: OpenSourcesError = { kind: 'permanent', message: 'with no list of the teams, nobody knows which group is one' };

type Members = Pick<OpenGroups, 'listings' | 'members'> & { readonly hasTeams: boolean };

const membersOf = async ({ reader, logger }: Deps, { ask }: Asking): Promise<Members> => {
  const [teams, groups] = await Promise.all([ask(reader.teams), ask(reader.groups)]);
  const isTeam = new Set(teams?.ok === true ? teams.value.map(({ id }) => id) : []);
  const alone: Listed = groups?.ok === true ? ok(groups.value.filter(({ id }) => !isTeam.has(id))) : groups;
  const listings = [listingOf(logger, { kind: 'team' }, teams), listingOf(logger, { kind: 'group' }, teams?.ok === false ? err(UNPLACED) : alone)];
  const kindOf = (id: string): SourceParent['kind'] => (isTeam.has(id) ? 'team' : 'group');
  return { listings, members: groups?.ok === true ? groups.value.map(({ id, name }) => ({ kind: kindOf(id), id, name })) : undefined, hasTeams: teams?.ok === true };
};

export const createOpenGroups =
  (deps: Deps, asking: Asking) =>
  async (before: NewSources, held: HeldSources): Promise<OpenGroups> => {
    const sitesAsked = asking.ask(deps.reader.sites);
    const { listings, members, hasTeams } = await membersOf(deps, asking);
    const sources = listings.flatMap(foundIn);
    const ids = [...new Set([...sources, ...(members ?? [])].map(({ id }) => id))];
    const addresses = await addressesOf(deps, asking, ids, before);
    const isUnread = (id: string): boolean => addresses[id] === undefined;
    // A group from before that gets a team goes in without its site, which was copied or left out then.
    const seenGroups = new Set(before.known.flatMap(({ kind, id }) => (kind === 'group' ? [id] : [])));
    const waiting = sources.filter((source) => isUnread(source.id) && !seenGroups.has(source.id) && isUnseen(source, before, held));
    const waitingIds = new Set(waiting.map(({ id }) => id));
    // A new team or group goes in with its site, so a person is asked one time for both.
    const withSite = (source: OpenSource): OpenSource => {
      const siteUrl = seenGroups.has(source.id) ? '' : (addresses[source.id] ?? '');
      return siteUrl === '' ? source : { ...source, siteUrl };
    };
    const placed = listings.map(({ found, ...listing }): Listing =>
      found === undefined ? listing : { ...listing, found: found.filter(({ id }) => !waitingIds.has(id)).map(withSite) }
    );

    const sites = await sitesAsked;
    const listed = sites?.ok === true ? sites.value : [];
    const { listing, owned } = sitesOf(listingOf(deps.logger, { kind: 'site' }, sites), listed, addresses, members !== undefined && !ids.some(isUnread));
    return {
      listings: [...placed, listing],
      members,
      waiting,
      isUnplaced: (id) => !hasTeams || waitingIds.has(id),
      ownedSites: owned,
      addresses,
      heldSiteUrls: listed.flatMap(({ id, webUrl }) => (held.keys.has(`site:${id}`) ? [webUrl] : [])),
    };
  };
