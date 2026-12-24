import type { SiteListPart, ToldLeftOut } from './site-list-part.ts';
import type { SiteRef } from './site-state.ts';

// The sites a run listed, kept so the next run can draw its picker at once. Finding them takes three
// listings and a lookup per site the index does not name, tens of seconds, and the answer barely
// changes between runs: showing what was there last time and refreshing behind it trades a site that
// appeared since (it arrives one run late, and `--refresh` fetches it now) for never waiting again.
// `short` names the parts of the list that Microsoft refused, none when it came whole. Absent from a file of
// an older version, which did not know: such a list is good to choose from, and not to take whole.
// `told`: what this list left out and the person was told, so that it is said one time.
export type SiteCache = { readonly listedAt: string; readonly sites: ReadonlyArray<SiteRef>; readonly short?: ReadonlyArray<SiteListPart>; readonly told?: ToldLeftOut };

// Bumped whenever the shape below changes, so a cache an older version wrote is passed over rather
// than half-understood. The cost of being wrong here is a picker built from nonsense.
const CACHE_VERSION = 1;

export const serializeSiteCache = (sites: ReadonlyArray<SiteRef>, listedAt: string, short?: ReadonlyArray<SiteListPart>, told?: ToldLeftOut): string =>
  `${JSON.stringify({ version: CACHE_VERSION, listedAt, sites, short, told }, undefined, 2)}\n`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const readString = (record: Record<string, unknown>, key: string): string | undefined => {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
};

const siteOf = (raw: unknown): ReadonlyArray<SiteRef> => {
  if (!isRecord(raw)) return [];
  const id = readString(raw, 'id');
  const name = readString(raw, 'name');
  return id === undefined || name === undefined ? [] : [{ id, name, webUrl: readString(raw, 'webUrl') ?? '' }];
};

const partOf = (raw: unknown): ReadonlyArray<SiteListPart> => {
  if (!isRecord(raw)) return [];
  const id = readString(raw, 'id');
  const name = readString(raw, 'name');
  return id === undefined || name === undefined ? [] : [{ id, name }];
};

// One that cannot be read was not told: the person then hears of it one time more.
const toldIn = (raw: unknown): ToldLeftOut | undefined => {
  if (!isRecord(raw) || !Array.isArray(raw['ids'])) return undefined;
  return { ids: raw['ids'].filter((id) => typeof id === 'string'), archived: typeof raw['archived'] === 'number' ? raw['archived'] : 0 };
};

// `undefined` means "no usable cache", which the caller answers by listing for real. Every reason to
// refuse lands here: unreadable text, a version we do not know, and a list naming nothing, since an
// empty list is indistinguishable from a tenant you can read nothing in and would hide the real one.
export const parseSiteCache = (text: string): SiteCache | undefined => {
  const raw = parsed(text);
  if (!isRecord(raw) || raw['version'] !== CACHE_VERSION) return undefined;
  const listedAt = readString(raw, 'listedAt');
  const sites = Array.isArray(raw['sites']) ? raw['sites'].flatMap(siteOf) : [];
  const short = Array.isArray(raw['short']) ? raw['short'].flatMap(partOf) : undefined;
  const told = toldIn(raw['told']);
  return listedAt === undefined || sites.length === 0 ? undefined : { listedAt, sites, ...(short === undefined ? {} : { short }), ...(told === undefined ? {} : { told }) };
};

// JSON.parse throws on malformed text; a pure-domain fallback (rule 17) turns that into "no cache".
const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
