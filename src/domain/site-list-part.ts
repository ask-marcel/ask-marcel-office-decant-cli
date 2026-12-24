import { siteUrlOfFile } from './shared-site.ts';

// The parts a list of sites is put together from, as the library names those it could not read: the path of
// the request. They are told apart from a group or a site by this prefix, and named for a person.
const PREFIX = 'sites:';

export type SiteListPart = { readonly id: string; readonly name: string };

export const isSiteListPart = (part: { readonly id: string }): boolean => part.id.startsWith(PREFIX);

export const siteListPart = (source: string, name: string): SiteListPart => ({ id: `${PREFIX}${source}`, name });

const NAMES: ReadonlyArray<readonly [string, string]> = [
  ['/me/drive/sharedWithMe', 'sites shared with you'],
  ['/me/drives', 'your OneDrive'],
  ['/me/joinedTeams', 'sites of your teams'],
  ['/me/memberOf', 'sites of your groups'],
  ['/teams/', 'sites of your teams'],
  ['/groups/', 'sites of your groups'],
  ['/me/', 'sites you used lately'],
];

const OTHER = 'a shared library';

// Of a site that is known already: only its other libraries are missing here, and those are listed when the
// site is read.
const KNOWN_SITE = '/sites/';

export const refusedSource = (source: string): SiteListPart | undefined =>
  source.startsWith(KNOWN_SITE) ? undefined : siteListPart(source, NAMES.find(([start]) => source.startsWith(start))?.[1] ?? OTHER);

// What a new list of the sites does not have and no later run asks for. `places`: what Microsoft refused, by
// its name or address, with the id it has as a part. `archived`: how many sites the search left out because they are locked or archived.
export type SitesLeftOut = { readonly places: ReadonlyArray<SiteListPart>; readonly archived: number };

export const NOTHING_LEFT_OUT: SitesLeftOut = { places: [], archived: 0 };

// What the last list left out and the person was told: the ids of the places, and the number.
export type ToldLeftOut = { readonly ids: ReadonlyArray<string>; readonly archived: number };

// `stored` is given when the new list lacks a part: a place can then be missing from the answer and still be refused.
export const toldAfter = ({ places, archived }: SitesLeftOut, stored: ToldLeftOut | undefined): ToldLeftOut => ({
  ids: [...new Set([...(stored?.ids ?? []), ...places.map(({ id }) => id)])],
  archived,
});

export const untold = ({ places, archived }: SitesLeftOut, stored: ToldLeftOut | undefined): SitesLeftOut => ({
  places: places.filter(({ id }) => stored?.ids.includes(id) !== true),
  archived: archived === stored?.archived ? 0 : archived,
});

export const isNothing = ({ places, archived }: SitesLeftOut): boolean => places.length + archived === 0;

// A library that Microsoft refused, as the list of the libraries names it: the path of the request, the name
// or the address when one is known, and the ways it was found.
export type RefusedDrive = { readonly source: string; readonly name: string; readonly foundBy: ReadonlyArray<unknown>; readonly status: number | undefined };

export type DriveLeftOut = { readonly part: SiteListPart } | { readonly place: SiteListPart };

// A place you are a member of. Any other one was only shared with you or used.
const MEMBER_WAYS: ReadonlyArray<unknown> = ['joinedTeam', 'memberOfGroup', 'channel'];

const LOCKED = 423;
const OWN_LIST = '/me/';
const CHANNELS = /^\/teams\/[^/]+\/channels$/;

// A place you are a member of is a part that is asked for again. One that is locked, and one that was only
// shared or used, is named and no more: such an answer mostly lasts. The name says what was refused, for the
// site itself can be in the list by another way. A list of recent files that is refused says nothing of a
// place, and the other libraries of a known site are listed when the site is read.
export const driveLeftOut = ({ source, name, foundBy, status }: RefusedDrive): DriveLeftOut | undefined => {
  const part = refusedSource(source);
  if (part === undefined || source.startsWith(OWN_LIST)) return undefined;
  // The address of a file is cut to its site: the name of the file is of no use here.
  const known = name === source ? undefined : siteUrlOfFile(name);
  if (!foundBy.some((way) => MEMBER_WAYS.includes(way))) return { place: siteListPart(source, known ?? part.name) };
  const what = CHANNELS.test(source) ? 'private channels' : 'library';
  const named = siteListPart(source, known === undefined ? part.name : `${known} (${what})`);
  return status === LOCKED ? { place: named } : { part: named };
};
