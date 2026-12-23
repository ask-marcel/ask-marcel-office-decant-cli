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
