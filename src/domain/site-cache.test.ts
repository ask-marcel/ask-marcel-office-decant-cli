import { describe, expect, it } from 'bun:test';
import { parseSiteCache, serializeSiteCache } from './site-cache.ts';

const SITES = [
  { id: 'contoso,1,2', name: 'Espace Contoso', webUrl: 'https://tenant.sharepoint.com/sites/Espace' },
  { id: 'contoso,3,4', name: 'Partage', webUrl: 'https://tenant.sharepoint.com/sites/Partage' },
];

describe('remembering the sites a run listed', () => {
  it('the sites one run listed are read back unchanged by the next', () => {
    expect(parseSiteCache(serializeSiteCache(SITES, '2026-08-27T20:14:00Z'))).toEqual({ listedAt: '2026-08-27T20:14:00Z', sites: SITES });
  });

  it('a cache written by an older version is ignored rather than half-understood', () => {
    expect(parseSiteCache(JSON.stringify({ version: 0, listedAt: '2026-08-27T20:14:00Z', sites: SITES }))).toBeUndefined();
  });

  it('a cache that is not JSON at all is ignored rather than crashing the picker', () => {
    expect(parseSiteCache('not json {')).toBeUndefined();
  });

  it('a stored entry missing its id or its name is left out rather than filed under nothing', () => {
    const text = JSON.stringify({
      version: 1,
      listedAt: '2026-08-27T20:14:00Z',
      sites: [
        { id: 'contoso,1,2', name: 'Kept', webUrl: 'https://tenant.sharepoint.com/sites/Kept' },
        { id: 'contoso,3,4' },
        { name: 'No id at all' },
        'not an object',
        { id: 5, name: 'Id that is not text' },
        { id: 'contoso,7,8', name: 'No address' },
      ],
    });

    expect(parseSiteCache(text)?.sites).toEqual([
      { id: 'contoso,1,2', name: 'Kept', webUrl: 'https://tenant.sharepoint.com/sites/Kept' },
      { id: 'contoso,7,8', name: 'No address', webUrl: '' },
    ]);
  });

  it('a cache whose sites are not a list at all is ignored rather than read as one', () => {
    expect(parseSiteCache(JSON.stringify({ version: 1, listedAt: '2026-08-27T20:14:00Z', sites: 'not a list' }))).toBeUndefined();
  });

  it('a cache with sites but no time on it is ignored, since the picker says when it was listed', () => {
    expect(parseSiteCache(JSON.stringify({ version: 1, sites: SITES }))).toBeUndefined();
  });

  it('a cache naming no sites is ignored, so an empty list never stands in for a real one', () => {
    expect(parseSiteCache(serializeSiteCache([], '2026-08-27T20:14:00Z'))).toBeUndefined();
  });

  it('an entry that is null is left out, and the sites beside it stay', () => {
    expect(parseSiteCache(JSON.stringify({ version: 1, listedAt: '2026-08-27T20:14:00Z', sites: [null, ...SITES] }))?.sites).toEqual(SITES);
  });

  it('a cache that holds null in place of a list is ignored rather than crashing the picker', () => {
    expect(parseSiteCache('null')).toBeUndefined();
  });
});

describe('remembering which parts of the list Microsoft refused', () => {
  const PARTS = [
    { id: 'sites:/me/drives', name: 'your OneDrive' },
    { id: 'sites:/me/joinedTeams', name: 'sites of your teams' },
  ];
  const cacheWith = (short: unknown): string => JSON.stringify({ version: 1, listedAt: '2026-08-27T20:14:00Z', sites: SITES, short });

  it('the refused parts one run wrote are read back unchanged by the next', () => {
    expect(parseSiteCache(serializeSiteCache(SITES, '2026-08-27T20:14:00Z', PARTS))?.short).toEqual(PARTS);
  });

  it('a list that came whole says so, and a file of an older version says nothing of it', () => {
    expect(parseSiteCache(serializeSiteCache(SITES, '2026-08-27T20:14:00Z', []))?.short).toStrictEqual([]);
    expect(Object.keys(parseSiteCache(serializeSiteCache(SITES, '2026-08-27T20:14:00Z')) ?? {})).toEqual(['listedAt', 'sites']);
  });

  it('a part without its id or its name is left out, and so is one that is no part at all', () => {
    const text = cacheWith([PARTS[0], { id: 'no-name' }, { name: 'no id' }, {}, null, 'not a part', { id: 5, name: 'an id that is no text' }, PARTS[1]]);

    expect(parseSiteCache(text)?.short).toEqual(PARTS);
  });
});

describe('what the last list left out and the person was told', () => {
  const day = '2026-08-27T20:14:00Z';
  const told = { ids: ['sites:/drives/d1'], archived: 3 };

  it('comes back as it was kept', () => {
    expect(parseSiteCache(serializeSiteCache(SITES, day, [], told))).toEqual({ listedAt: day, sites: SITES, short: [], told });
  });

  it('is not known when it cannot be read, and the list is good all the same', () => {
    const withTold = (raw: unknown): unknown => parseSiteCache(JSON.stringify({ version: 1, listedAt: day, sites: SITES, told: raw }));

    expect(withTold('odd')).toEqual({ listedAt: day, sites: SITES });
    expect(withTold({ ids: 'odd' })).toEqual({ listedAt: day, sites: SITES });
    expect(withTold({ ids: ['a', 7], archived: '3' })).toEqual({ listedAt: day, sites: SITES, told: { ids: ['a'], archived: 0 } });
  });
});
