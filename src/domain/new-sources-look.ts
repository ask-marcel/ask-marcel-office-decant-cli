import { keyOf, nextLookAfter, scopeOf } from './new-sources.ts';
import type { NewKind, NewSource, NewSources, OpenSource, SeenSource, SourceParent } from './new-sources.ts';
import { comparableUrl } from './shared-site.ts';

// What one listing gave. No `found`: it gave no answer, so what is known of it stays as it is. `isRefused`: Graph says no
// each time, which is no failure of the look.
export type Listing = { readonly kind: NewKind; readonly parent?: SourceParent; readonly found?: ReadonlyArray<OpenSource>; readonly isRefused?: boolean };

// What the knowledge base holds: the sources by `keyOf`, and the addresses of its sites.
export type HeldSources = { readonly keys: ReadonlySet<string>; readonly siteUrls: ReadonlySet<string> };

export const heldSources = (sources: ReadonlyArray<{ readonly kind: string; readonly id: string }>, siteUrls: ReadonlyArray<string>): HeldSources => ({
  keys: new Set(sources.map(keyOf)),
  siteUrls: new Set(siteUrls.map(comparableUrl)),
});

// The site of a team or a group. A site alone is copied by its id, which stays when its address changes.
const siteArgs = ({ kind, siteUrl }: OpenSource, held: HeldSources): ReadonlyArray<string> =>
  kind === 'site' || siteUrl === undefined || held.siteUrls.has(comparableUrl(siteUrl)) ? [] : ['--site-url', siteUrl];

// A channel has none: `--team` takes every channel of the team, also one that the person left out.
const OWN_ARGS: Readonly<Record<NewKind, (source: OpenSource) => ReadonlyArray<string>>> = {
  team: ({ id }) => ['--team', id],
  group: ({ id }) => ['--group-id', id],
  site: ({ id }) => ['--site-id', id],
  channel: () => [],
  plan: ({ id }) => ['--plan', id],
  library: ({ id, parent }) => (parent === undefined ? [] : ['--site-id', parent.id, '--drive-id', id]),
  notebook: ({ id }) => ['--notebook', id],
};

const copyOf = (source: OpenSource, held: HeldSources): Pick<NewSource, 'copy'> => {
  const args = [...(held.keys.has(keyOf(source)) ? [] : OWN_ARGS[source.kind](source)), ...siteArgs(source, held)];
  return args.length === 0 ? {} : { copy: args };
};

const isCopied = (source: OpenSource, held: HeldSources): boolean => held.keys.has(keyOf(source)) && siteArgs(source, held).length === 0;

// Written again in each look: what is missing can change.
const withCopy = ({ kind, id, name, parent, siteUrl, firstSeen }: NewSource, held: HeldSources): NewSource => {
  const source = { ...seenOf({ kind, id, name, parent }), ...(siteUrl !== undefined && { siteUrl }) };
  return { ...source, firstSeen, ...copyOf(source, held) };
};

const seenOf = ({ kind, id, name, parent }: SeenSource): SeenSource => ({ kind, id, name, ...(parent !== undefined && { parent }) });

// A team is a group too, under the same id. So the answer on one is the answer on the other, and a group that was a team
// is not new.
const isKnown = (source: SeenSource, before: Pick<NewSources, 'never' | 'known'>): boolean =>
  before.never.some(({ id }) => id === source.id) ||
  before.known.some((seen) => keyOf(seen) === keyOf(source) || (source.kind === 'group' && seen.kind === 'team' && seen.id === source.id));

// If this look would name the source as new: no earlier look saw it, and its listing gave an answer before.
export const isUnseen = (source: SeenSource, before: NewSources, held: HeldSources): boolean =>
  before.answered[scopeOf(source.kind, source.parent)] !== undefined && !isKnown(source, before) && !held.keys.has(keyOf(source));

type Judged = { readonly news: ReadonlyMap<string, NewSource>; readonly known: ReadonlyArray<SeenSource> };

const isNewParent = (parent: SourceParent | undefined, news: ReadonlyMap<string, NewSource>): boolean =>
  parent !== undefined && (news.has(`team:${parent.id}`) || news.has(`group:${parent.id}`));

// What a source is after this look. `seen`: it stays as it was.
type Verdict = 'entry' | 'known' | 'new' | 'seen';

const verdictOn = (source: OpenSource, isFirst: boolean, isEntry: boolean, before: NewSources, held: HeldSources): Verdict => {
  if (isEntry) return 'entry';
  if (isFirst || held.keys.has(keyOf(source))) return 'known';
  return isKnown(source, before) ? 'seen' : 'new';
};

// The first answer of a listing is where the news starts from: nobody knows which of it was left out on purpose. The plans
// of a new team are the exception, since all of it is new. A group that gets a team is still the same entry.
const judged = (listings: ReadonlyArray<Listing>, before: NewSources, held: HeldSources, at: string): Judged => {
  const news = new Map(before.new.map((entry) => [keyOf(entry), entry] as const));
  const known = new Map(before.known.map((entry) => [keyOf(entry), entry] as const));
  const judge = (source: OpenSource, isFirst: boolean): void => {
    const key = keyOf(source);
    const entry = news.get(key);
    const verdict = verdictOn(source, isFirst, entry !== undefined, before, held);
    if (verdict === 'known') known.set(key, seenOf(source));
    if (verdict === 'entry' || verdict === 'new') news.set(key, { firstSeen: news.get(`group:${source.id}`)?.firstSeen ?? at, ...entry, ...source });
  };
  for (const { kind, parent, found } of listings) {
    const isFirst = before.answered[scopeOf(kind, parent)] === undefined && !isNewParent(parent, news);
    for (const source of found ?? []) judge(source, isFirst);
  }
  return { news, known: [...known.values()] };
};

// An entry whose listing gave an answer without it is gone at the source. So is one whose listing was not asked, because
// the team, the group or the site above it is gone. When the groups gave no answer, nobody knows that.
const isGone = (entry: NewSource, listings: ReadonlyArray<Listing>): boolean => {
  if (listings.some(({ found }) => found?.some((source) => keyOf(source) === keyOf(entry)))) return false;
  const own = listings.find(({ kind, parent }) => scopeOf(kind, parent) === scopeOf(entry.kind, entry.parent));
  return own === undefined ? listings.some(({ kind, found }) => kind === 'group' && found !== undefined) : own.found !== undefined;
};

export type Look = {
  readonly at: string;
  readonly listings: ReadonlyArray<Listing>;
  // The new teams and groups that have no site in this look, because Graph did not say it.
  readonly waiting: ReadonlyArray<SeenSource>;
  // The sites of the teams and the groups, which are no entry of their own.
  readonly ownedSites: ReadonlyArray<SeenSource>;
  readonly addresses: NewSources['addresses'];
  // False when the look stopped before its last listing.
  readonly isWhole: boolean;
};

export const afterLook = (before: NewSources, look: Look, held: HeldSources): NewSources => {
  const { at, listings, waiting } = look;
  const { news, known } = judged(listings, before, held, at);
  const present = [...news.values()].filter((entry) => !isGone(entry, listings));
  const answered = listings.flatMap(({ kind, parent, found }) => (found === undefined ? [] : [[scopeOf(kind, parent), at] as const]));
  const owned = look.ownedSites.filter((site) => !known.some((seen) => keyOf(seen) === keyOf(site)));
  return {
    lookedAt: at,
    nextLookAt: nextLookAfter(at, look.isWhole && waiting.length === 0),
    firstLook: before.lookedAt === '' ? { at, notCopied: known.filter((source) => !held.keys.has(keyOf(source))).length } : before.firstLook,
    new: present.filter((entry) => !isCopied(entry, held)).map((entry) => withCopy(entry, held)),
    waiting,
    never: before.never,
    known: [...known, ...owned.map(seenOf), ...present.filter((entry) => isCopied(entry, held)).map(seenOf)],
    answered: { ...before.answered, ...Object.fromEntries(answered) },
    addresses: look.addresses,
    failed: [...new Set(listings.flatMap(({ kind, found, isRefused }) => (found === undefined && isRefused !== true ? [kind] : [])))],
  };
};
