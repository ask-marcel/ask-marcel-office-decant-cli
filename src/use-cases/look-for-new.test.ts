import { describe, expect, it } from 'bun:test';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import {
  FILE,
  FIRST,
  NEW_TEAM,
  SITE_URL,
  STORE,
  afterFirst,
  createStoreFiles,
  day,
  item,
  lookAt,
  newOn,
  openWith,
  plan,
  site,
  synced,
} from '../test-helpers/look-for-new-harness.ts';
import { readNewSources } from './look-for-new.ts';

describe('the first look', () => {
  it('names nothing as new, and counts what the knowledge base does not hold', async () => {
    const files = createStoreFiles();
    const { sources, calls } = await lookAt(files, day(1), FIRST);

    // t2, g1, s2, c2, p0, p1, d2, n0 and n1. A team counts one time with its inbox and its site, and so does the plan of a group.
    expect(sources).toMatchObject({ lookedAt: day(1), nextLookAt: day(2), firstLook: { at: day(1), notCopied: 9 }, new: [], never: [], failed: [] });
    expect(calls).toEqual([
      'sites',
      'teams',
      'groups',
      'address:t1',
      'address:t2',
      'address:g1',
      'plans:own',
      'plans:t1',
      'plans:t2',
      'plans:g1',
      'channels:t1',
      'libraries:s1',
      'notebooks:own',
      'notebooks:s1',
    ]);
    expect(await readNewSources({ files, logger: createLoggerFake(), kbRoot: 'kb' })).toEqual(sources);
    expect(JSON.parse(files.written.get(FILE) ?? '{}')).toMatchObject({ version: 1 });
  });
});

describe('a later look', () => {
  it('names each new source with the command that copies it, and asks for an address one time', async () => {
    const files = await afterFirst();
    const { sources, calls } = await lookAt(files, day(2), {
      ...NEW_TEAM,
      groups: [...(NEW_TEAM.groups ?? []), item('g2')],
      channels: { t1: [item('c1'), item('c2'), item('c3')] },
      plans: { ...FIRST.plans, own: [plan('p0', ''), plan('p2', '')], t3: [plan('p3', 't3')] },
      libraries: { s1: [item('d1'), item('d2'), item('d3')] },
      notebooks: { own: [item('n0'), item('n2')], s1: [item('n1'), item('n3')] },
      sites: [...(FIRST.sites ?? []), site('s3', SITE_URL), site('s4')],
      siteUrls: { ...FIRST.siteUrls, t3: SITE_URL, g2: 'https://contoso.sharepoint.com/sites/two' },
    });
    const [team, one] = [
      { kind: 'team', id: 't1', name: 'Name of t1' },
      { kind: 'site', id: 's1', name: 'Name of s1' },
    ];

    const firstSeen = day(2);
    expect(sources?.new as unknown).toEqual([
      { ...item('t3'), kind: 'team', siteUrl: SITE_URL, firstSeen, copy: ['--team', 't3', '--site-url', SITE_URL] },
      {
        ...item('g2'),
        kind: 'group',
        siteUrl: 'https://contoso.sharepoint.com/sites/two',
        firstSeen,
        copy: ['--group-id', 'g2', '--site-url', 'https://contoso.sharepoint.com/sites/two'],
      },
      { ...item('s4'), kind: 'site', siteUrl: site('s4').webUrl, firstSeen, copy: ['--site-id', 's4'] },
      { ...item('p2'), kind: 'plan', firstSeen, copy: ['--plan', 'p2'] },
      { ...item('p3'), kind: 'plan', parent: { ...item('t3'), kind: 'team' }, firstSeen, copy: ['--plan', 'p3'] },
      { ...item('c3'), kind: 'channel', parent: team, firstSeen },
      { ...item('d3'), kind: 'library', parent: one, firstSeen, copy: ['--site-id', 's1', '--drive-id', 'd3'] },
      { ...item('n2'), kind: 'notebook', firstSeen, copy: ['--notebook', 'n2'] },
      { ...item('n3'), kind: 'notebook', parent: one, firstSeen, copy: ['--notebook', 'n3'] },
    ]);
    expect(sources?.firstLook).toEqual({ at: day(1), notCopied: 9 });
    expect(calls.filter((call) => call.startsWith('address'))).toEqual(['address:t3', 'address:g2']);
    expect((await lookAt(files, day(3), FIRST)).calls.filter((call) => call.startsWith('address'))).toHaveLength(0);
  });

  it('comes 24 hours after the last one, and gives the answer of the last one until then', async () => {
    const files = await afterFirst();

    expect(await lookAt(files, '2026-12-02T07:59:59.999Z', NEW_TEAM)).toMatchObject({ sources: { lookedAt: day(1), new: [] }, calls: [] });
    expect((await lookAt(files, day(2), NEW_TEAM)).sources?.new.map(({ id }) => id)).toEqual(['t3']);
  });

  it.each(['2027-01-01T00:00:00Z', 'yesterday'])('comes at once when the time of the next one is no time that a look gives (%s)', async (nextLookAt) => {
    const files = await afterFirst();
    await files.writeText(FILE, (files.written.get(FILE) ?? '').replace(`"nextLookAt": "${day(2)}"`, `"nextLookAt": "${nextLookAt}"`));

    expect((await newOn(files, 1, NEW_TEAM)).map(({ id }) => id)).toEqual(['t3']);
  });

  it('keeps an entry with its first day until the knowledge base holds all of it, and names what is missing', async () => {
    const files = await afterFirst();
    await lookAt(files, day(2), NEW_TEAM);
    const team = { ...STORE, sources: [...(STORE.sources ?? []), synced('team', 't3')] };

    expect(await newOn(files, 3, NEW_TEAM)).toMatchObject([{ id: 't3', firstSeen: day(2), copy: ['--team', 't3', '--site-url', SITE_URL] }]);
    const half = (await lookAt(files, day(4), NEW_TEAM, team)).sources;
    expect(half?.new).toMatchObject([{ id: 't3', firstSeen: day(2), copy: ['--site-url', SITE_URL] }]);
    // Each source is in the file one time.
    const ids = (half?.known ?? []).map(({ kind, id }) => `${kind}:${id}`);
    expect([ids.includes('team:t3'), new Set(ids).size]).toEqual([false, ids.length]);
    const both = { ...team, sources: [...team.sources, synced('site', 's3', `${SITE_URL.toUpperCase().replace('HTTPS', 'https')}/`)] };
    expect(await newOn(files, 5, NEW_TEAM, both)).toHaveLength(0);
    // Deleted from the knowledge base by hand: that is no news.
    expect(await newOn(files, 6, NEW_TEAM)).toHaveLength(0);
  });

  it('takes an entry out when it is gone at the source, or when the team above it is no longer copied', async () => {
    const files = await afterFirst();
    const open = { ...NEW_TEAM, channels: { t1: [item('c1'), item('c2'), item('c3')] } };
    expect((await newOn(files, 2, open)).map(({ id }) => id)).toEqual(['t3', 'c3']);

    expect((await newOn(files, 3, openWith({ channels: open.channels }))).map(({ id }) => id)).toEqual(['c3']);
    expect(await newOn(files, 4, openWith({ channels: open.channels }), { sources: [synced('site', 's1')] })).toHaveLength(0);
  });

  it('does not name what the person does not want, as a team or as its group', async () => {
    const files = await afterFirst();
    const kept = JSON.parse(files.written.get(FILE) ?? '{}') as Record<string, unknown>;
    await files.writeText(FILE, JSON.stringify({ ...kept, never: [{ kind: 'group', ...item('t3') }] }));

    const { sources } = await lookAt(files, day(2), NEW_TEAM);
    expect(sources).toMatchObject({ new: [], never: [{ kind: 'group', id: 't3' }] });
  });

  it('a new group that then gets a team is one entry, from its first day', async () => {
    const files = await afterFirst();
    await lookAt(files, day(2), { ...NEW_TEAM, teams: FIRST.teams });

    expect(await newOn(files, 3, NEW_TEAM)).toEqual([{ ...item('t3'), kind: 'team', siteUrl: SITE_URL, firstSeen: day(2), copy: ['--team', 't3', '--site-url', SITE_URL] }]);
  });

  it('a group from before that gets a team is new without its site, and a team that is a group alone again is not', async () => {
    const siteUrls = { ...FIRST.siteUrls, g1: SITE_URL };
    const files = await afterFirst(openWith({ siteUrls }));
    const open = openWith({ teams: [...(FIRST.teams ?? []), item('g1')], siteUrls });

    expect(await newOn(files, 2, open)).toEqual([{ ...item('g1'), kind: 'team', firstSeen: day(2), copy: ['--team', 'g1'] }]);
    expect(await newOn(files, 3, openWith({ teams: [item('t1')] }))).toHaveLength(0);
  });

  it('what a listing gives for the first time is not new: the store got the team or the site since the last look', async () => {
    const files = await afterFirst();
    const store = { ...STORE, sources: [...(STORE.sources ?? []), synced('team', 't2'), synced('site', 's2', 'https://contoso.sharepoint.com/sites/s2')] };
    const open = openWith({ channels: { ...FIRST.channels, t2: [item('c8')] }, libraries: { ...FIRST.libraries, s2: [item('d8')] } });

    expect(await newOn(files, 2, open, store)).toHaveLength(0);
    const later = { ...open, channels: { ...open.channels, t2: [item('c8'), item('c9')] } };
    expect((await newOn(files, 3, later, store)).map(({ id }) => id)).toEqual(['c9']);
  });

  it('asks a Loop workspace and a OneDrive for no library and no notebook', async () => {
    const personal = [synced('site', 'o1', 'https://contoso-my.sharepoint.com/personal/jane'), synced('site', 'l1', 'https://contoso.sharepoint.com/contentstorage/CSP_1')];

    expect((await lookAt(createStoreFiles(), day(1), {}, { sources: personal })).calls).toEqual(['sites', 'teams', 'groups', 'plans:own', 'notebooks:own']);
  });
});
