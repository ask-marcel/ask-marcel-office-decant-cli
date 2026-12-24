import { describe, expect, it } from 'bun:test';
import { FIRST, NEW_TEAM, SITE_URL, STORE, afterFirst, createStoreFiles, day, item, lookAt, newOn, openWith, plan, site, synced } from '../test-helpers/look-for-new-harness.ts';
import type { StoreSeed } from '../test-helpers/look-for-new-harness.ts';

const withSites = (...ids: ReadonlyArray<string>): typeof FIRST => openWith({ sites: [...(FIRST.sites ?? []), ...ids.map((id) => site(id))] });
const RENAMED = 'https://contoso.sharepoint.com/sites/budget-2027';
const holding = (...sources: NonNullable<StoreSeed['sources']>): StoreSeed => ({ ...STORE, sources: [...(STORE.sources ?? []), ...sources] });

describe('a site with no team and no group', () => {
  it('is new when it comes, until the knowledge base holds it', async () => {
    const files = await afterFirst();

    expect(await newOn(files, 2, withSites('s4'))).toEqual([{ ...item('s4'), kind: 'site', siteUrl: site('s4').webUrl, firstSeen: day(2), copy: ['--site-id', 's4'] }]);
    expect(await newOn(files, 3, withSites('s4'), holding(synced('site', 's4', site('s4').webUrl)))).toHaveLength(0);
    expect(await newOn(files, 4, withSites('s4'))).toHaveLength(0);
  });

  it('is new also when it has no address', async () => {
    expect((await newOn(await afterFirst(), 2, openWith({ sites: [...(FIRST.sites ?? []), site('s5', '')] }))).map(({ id }) => id)).toEqual(['s5']);
  });

  it('is no Loop workspace and no OneDrive', async () => {
    const more = [site('l1', 'https://contoso.sharepoint.com/contentstorage/CSP_1'), site('o1', 'https://contoso-my.sharepoint.com/personal/jane')];

    expect(await newOn(await afterFirst(), 2, openWith({ sites: [...(FIRST.sites ?? []), ...more] }))).toHaveLength(0);
  });
});

describe('the site of a team or a group', () => {
  it('is no entry of its own when the index names it days after the team, or under a new address', async () => {
    const files = await afterFirst();
    const team = await newOn(files, 2, NEW_TEAM);
    expect(team.map(({ id }) => id)).toEqual(['t3']);

    const listed = { ...NEW_TEAM, sites: [...(FIRST.sites ?? []), site('s3', SITE_URL)] };
    expect((await newOn(files, 3, listed)).map(({ id }) => id)).toEqual(['t3']);
    // The team that was left out at the first look has the site s9, which now has another address.
    const renamed = [site('s1'), site('s2'), site('s9', RENAMED), site('s3', SITE_URL)];
    expect((await newOn(files, 4, { ...listed, sites: renamed })).map(({ id }) => id)).toEqual(['t3']);
  });

  it('is given with its present address, also when that changes before the person copies it', async () => {
    const files = await afterFirst();
    await lookAt(files, day(2), NEW_TEAM);
    const moved = { ...NEW_TEAM, siteUrls: { ...FIRST.siteUrls, t3: RENAMED }, sites: [...(FIRST.sites ?? []), site('s3', RENAMED)] };

    expect(await newOn(files, 3, moved)).toMatchObject([{ id: 't3', firstSeen: day(2), siteUrl: RENAMED, copy: ['--team', 't3', '--site-url', RENAMED] }]);
    // Copied under the address from before: it is the same site.
    expect(await newOn(files, 4, moved, holding(synced('team', 't3'), synced('site', 's3', SITE_URL)))).toHaveLength(0);
  });

  it('is found for a new team of a person in 150 teams', async () => {
    const many = Array.from({ length: 150 }, (_, index) => item(`m${index}`));
    const urls = Object.fromEntries(many.map(({ id }) => [id, site(`of-${id}`).webUrl]));
    const files = createStoreFiles();
    await lookAt(files, day(1), { teams: many, groups: many, siteUrls: urls });
    const more = [...many, item('t3')];
    const { sources, calls } = await lookAt(files, day(2), { teams: more, groups: more, siteUrls: { ...urls, t3: SITE_URL } });

    expect(sources?.new).toMatchObject([{ id: 't3', siteUrl: SITE_URL }]);
    expect(calls.filter((call) => call.startsWith('address'))).toEqual(['address:t3']);
  });
});

describe('a team or a group that the person does not want', () => {
  const refusing = async (kind: string): Promise<ReturnType<typeof createStoreFiles>> => {
    const files = await afterFirst();
    const kept = JSON.parse(files.written.get('kb/.new-sources.json') ?? '{}') as Record<string, unknown>;
    await files.writeText('kb/.new-sources.json', JSON.stringify({ ...kept, never: [{ kind, ...item('t3') }] }));
    return files;
  };
  // The list of the plans shared with the person has the plans of a group too.
  const open = { ...NEW_TEAM, plans: { ...FIRST.plans, own: [...(FIRST.plans?.['own'] ?? []), plan('p3', 't3')], t3: [plan('p3', 't3')] } };

  it.each(['team', 'group'])('is not asked for its plans, and no plan of it is new (%s)', async (kind) => {
    const { sources, calls } = await lookAt(await refusing(kind), day(2), open);

    expect([sources?.new, sources?.failed, calls.includes('plans:t3')]).toEqual([[], [], false]);
  });

  it.each(['team' as const, 'group' as const])('is asked for them when it is copied all the same (%s)', async (kind) => {
    expect((await lookAt(await refusing('team'), day(2), open, holding(synced(kind, 't3')))).calls).toContain('plans:t3');
  });
});
