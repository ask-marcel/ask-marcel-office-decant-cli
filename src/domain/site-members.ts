import { renderFrontMatter, withFrontMatter } from './front-matter.ts';
import { linkDestination } from './markdown-link.ts';
import type { PeopleState } from './people-state.ts';
import { compareText } from './utilities/compare-text.ts';
import { firstText } from './utilities/first-text.ts';

// Who can open a SharePoint site, as `list-sharepoint-site-members` answers it: the people of the
// Microsoft 365 group that owns the site, and the grants on its document library. Graph does not
// say who is inside a SharePoint group, so a SharePoint group and a sharing link are a name and its
// roles, never a list of people.
// `id` is the Graph user id, which is how the page of the person under People/ is found.
export type SitePerson = { readonly id: string; readonly name: string; readonly mail: string; readonly guest: boolean };

// A SharePoint group by its name, or a sharing link by its scope (`organization`, `anonymous`).
export type SiteGrant = { readonly name: string; readonly roles: ReadonlyArray<string> };

export type SiteMembers = {
  readonly group?: { readonly name: string; readonly mail: string };
  readonly owners: ReadonlyArray<SitePerson>;
  readonly members: ReadonlyArray<SitePerson>;
  readonly sharePointGroups: ReadonlyArray<SiteGrant>;
  readonly sharingLinks: ReadonlyArray<SiteGrant>;
  readonly note: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const textOf = (value: Record<string, unknown>, key: string): string => {
  const found = value[key];
  return typeof found === 'string' ? found : '';
};

const listOf = (value: unknown, key: string): ReadonlyArray<Record<string, unknown>> => {
  const found = isRecord(value) ? value[key] : undefined;
  return Array.isArray(found) ? found.filter(isRecord) : [];
};

const personOf = (entry: Record<string, unknown>): SitePerson[] => {
  const [id, mail] = [textOf(entry, 'id'), textOf(entry, 'mail')];
  const name = firstText(textOf(entry, 'displayName'), mail, id);
  return name === '' ? [] : [{ id, name, mail, guest: textOf(entry, 'userType') === 'Guest' }];
};

const grantOf = (entry: Record<string, unknown>, key: string): SiteGrant[] => {
  const name = textOf(entry, key);
  const roles = Array.isArray(entry.roles) ? entry.roles.filter((role): role is string => typeof role === 'string') : [];
  return name === '' ? [] : [{ name, roles }];
};

const groupOf = (raw: unknown): Pick<SiteMembers, 'group'> => {
  const group = isRecord(raw) ? raw.group : undefined;
  if (!isRecord(group)) return {};
  const name = textOf(group, 'displayName');
  return name === '' ? {} : { group: { name, mail: textOf(group, 'mail') } };
};

// The grants on the library of a site, as Graph lists them: one names a SharePoint group, or holds a link.
export const siteAccessOf = (grants: ReadonlyArray<unknown>): Readonly<Record<'sharePointGroups' | 'sharingLinks', ReadonlyArray<unknown>>> => {
  const within = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);
  return {
    sharePointGroups: grants.map((grant) => ({ name: within(within(within(grant, 'grantedToV2'), 'siteGroup'), 'displayName'), roles: within(grant, 'roles') })),
    sharingLinks: grants.map((grant) => ({ scope: within(within(grant, 'link'), 'scope'), roles: within(grant, 'roles') })),
  };
};

export const parseSiteMembers = (raw: unknown): SiteMembers => ({
  ...groupOf(raw),
  owners: listOf(raw, 'owners').flatMap(personOf),
  members: listOf(raw, 'members').flatMap(personOf),
  sharePointGroups: listOf(raw, 'sharePointGroups').flatMap((entry) => grantOf(entry, 'name')),
  sharingLinks: listOf(raw, 'sharingLinks').flatMap((entry) => grantOf(entry, 'scope')),
  note: isRecord(raw) ? textOf(raw, 'note') : '',
});

// A site that answers with nobody (a caller Graph shows no grant to, say) gets no page: an empty
// one would read as a site nobody can open.
export const hasMembers = (found: SiteMembers): boolean =>
  found.group !== undefined || found.owners.length > 0 || found.members.length > 0 || found.sharePointGroups.length > 0 || found.sharingLinks.length > 0;

// The page of each person the People sync wrote, by user id, as a link from the site folder. A
// record that points outside the knowledge base is left out rather than linked somewhere wrong.
export const peopleLinksOf = (people: PeopleState, kbRoot: string, segment: string): ReadonlyMap<string, string> => {
  const prefix = `${kbRoot}/`;
  const up = '../'.repeat(segment.split('/').length);
  return new Map(Object.entries(people.people).flatMap(([id, record]) => (record.file.startsWith(prefix) ? [[id, `${up}${record.file.slice(prefix.length)}`] as const] : [])));
};

const personLine = (person: SitePerson, links: ReadonlyMap<string, string>): string => {
  const page = links.get(person.id);
  const name = page === undefined ? person.name : `[${person.name}](${linkDestination(page)})`;
  const mail = person.mail === '' || person.mail === person.name ? '' : ` (${person.mail})`;
  return `- ${name}${mail}${person.guest ? ', guest' : ''}`;
};

const grantLine = (grant: SiteGrant): string => (grant.roles.length === 0 ? `- ${grant.name}` : `- ${grant.name}: ${grant.roles.join(', ')}`);

const section = (heading: string, lines: ReadonlyArray<string>): ReadonlyArray<string> => (lines.length === 0 ? [] : [`## ${heading}`, '', ...lines, '']);

// Graph promises no order, and a page whose rows moved reads as changed with nobody added or taken
// away. Each list is put in order by name, a person with two addresses by the address after it.
const byName = <T extends { readonly name: string }>(entries: ReadonlyArray<T>, then: (entry: T) => string): ReadonlyArray<T> =>
  entries.toSorted((left, right) => compareText(left.name, right.name) || compareText(then(left), then(right)));

const mailOf = (person: SitePerson): string => person.mail;

const rolesOf = (grant: SiteGrant): string => grant.roles.join(', ');

export const renderSiteMembers = (site: { readonly name: string; readonly webUrl: string }, found: SiteMembers, links: ReadonlyMap<string, string> = new Map()): string => {
  const line = (person: SitePerson): string => personLine(person, links);
  const frontMatter = renderFrontMatter([
    ['source', site.webUrl],
    ['site', site.name],
    ['group', found.group?.name],
    ['group_mail', found.group?.mail === '' ? undefined : found.group?.mail],
  ]);
  const body = [
    `# Who can open ${site.name}`,
    '',
    ...section('Owners', byName(found.owners, mailOf).map(line)),
    ...section('Members', byName(found.members, mailOf).map(line)),
    ...section('SharePoint groups', byName(found.sharePointGroups, rolesOf).map(grantLine)),
    ...section('Sharing links', byName(found.sharingLinks, rolesOf).map(grantLine)),
    ...(found.note === '' ? [] : [`> ${found.note}`]),
  ];
  return withFrontMatter(frontMatter, body.join('\n'));
};
