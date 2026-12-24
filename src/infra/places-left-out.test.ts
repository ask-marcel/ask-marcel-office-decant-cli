import { describe, expect, it } from 'bun:test';
import type { SitesLeftOut } from '../domain/site-list-part.ts';
import { ok } from '../domain/result.ts';
import { placeNames } from '../domain/shared-site.ts';
import { createDriveReaderFromApi } from './drive-reader-marcel.ts';

const HOST = 'https://tenant.example';

type Entry = Readonly<Record<string, unknown>>;

const entry = (source: string, foundBy: ReadonlyArray<string>, status: number, name = source): Entry => ({
  part: 'drive',
  reason: 'refused',
  name,
  source,
  foundBy,
  error: { type: 'api_error', status, message: `refused with ${status}` },
});

// What the list of the sites says beside the sites, for these entries of `missing`.
const told = async (
  missing: unknown,
  search: Entry = {}
): Promise<{
  readonly refused: ReadonlyArray<readonly [string, string, number | undefined]>;
  readonly left: ReadonlyArray<{ readonly places: ReadonlyArray<string>; readonly archived: number }>;
}> => {
  const answers: Readonly<Record<string, unknown>> = {
    'search-all-accessible-sites': { value: [{ id: 'site-1', displayName: 'Offsite', webUrl: `${HOST}/sites/Offsite` }], ...search },
    'search-all-files': { value: [] },
    'list-accessible-drives': { value: [], missing },
  };
  const reader = createDriveReaderFromApi({
    graph: {},
    fs: {},
    commands: Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, { execute: async () => ok(answer) }])),
    sleep: async () => undefined,
  });
  const refused: Array<readonly [string, string, number | undefined]> = [];
  const left: SitesLeftOut[] = [];

  const found = await reader.listSites(
    (part, error) => refused.push([part.id, part.name, 'status' in error ? error.status : undefined]),
    undefined,
    (one) => {
      left.push(one);
      return undefined;
    }
  );
  expect(found.ok && found.value.map((site) => site.name)).toEqual(['Offsite']);
  return { refused, left: left.map(({ places, archived }) => ({ places: placeNames(places), archived })) };
};

describe('a library that Microsoft refused while the sites were listed', () => {
  it('of a place you are a member of is a part of the list that is asked for again, by what was refused', async () => {
    const { refused, left } = await told([
      entry('/groups/t1/drive', ['joinedTeam'], 403, 'Budget'),
      entry('/groups/g1/drive', ['memberOfGroup'], 400),
      entry('/teams/t1/channels', ['channel'], 403, 'Budget'),
      entry('/teams/t1/channels/c1/filesFolder', ['channel'], 403, 'Budget / Board'),
      entry('/drives/d1', ['sharedWithMe', 'channel'], 403, 'Budget / Venues'),
      entry('/drives/d2', ['sharedWithMe', 'channel'], 403, `${HOST}/sites/Venues/Documents/Menu%202026.docx`),
    ]);

    expect(refused).toEqual([
      ['sites:/groups/t1/drive', 'Budget (library)', 403],
      ['sites:/groups/g1/drive', 'sites of your groups', 400],
      ['sites:/teams/t1/channels', 'Budget (private channels)', 403],
      ['sites:/teams/t1/channels/c1/filesFolder', 'Budget / Board (library)', 403],
      ['sites:/drives/d1', 'Budget / Venues (library)', 403],
      ['sites:/drives/d2', `${HOST}/sites/Venues (library)`, 403],
    ]);
    expect(left).toStrictEqual([]);
  });

  it('that is locked, or was only shared with you or used, is named one time and not asked for again', async () => {
    const { refused, left } = await told([
      entry('/groups/t1/drive', ['joinedTeam'], 423, 'Budget'),
      entry('/drives/d1', ['sharedWithMe'], 403, `${HOST}/sites/Venues/Documents/plan.docx`),
      entry('/drives/d2', ['activity'], 403, `${HOST}/:w:/r/Sites/venues/_layouts/15/Doc.aspx?id=1`),
      entry('/drives/d3', ['activity'], 403, `${HOST}/personal/alex_martin/Documents/menu.docx`),
      entry('/drives/d4', ['activity'], 403),
    ]);

    expect(refused).toStrictEqual([]);
    expect(left).toEqual([{ places: ['Budget (library)', `${HOST}/sites/Venues`, `${HOST}/personal/alex_martin`, 'a shared library'], archived: 0 }]);
  });

  it('a name with a colon is no address, and two places with one name are counted', async () => {
    const { left } = await told([
      entry('/groups/t1/drive', ['joinedTeam'], 423, 'HR: Files'),
      entry('/groups/t2/drive', ['joinedTeam'], 423, 'IT: Files'),
      entry('/groups/t3/drive', ['joinedTeam'], 423, 'Budget: a/sites/b'),
      entry('/groups/t4/drive', ['joinedTeam'], 423, 'HR: Files'),
    ]);

    expect(left).toEqual([{ places: ['HR: Files (library) (2 places)', 'IT: Files (library)', 'Budget: a/sites/b (library)'], archived: 0 }]);
  });

  it('is not named when the list has its site, when only a list of recent files is refused, or when it is no library', async () => {
    const { refused, left } = await told([
      entry('/drives/d1', ['sharedWithMe'], 403, `${HOST}/sites/Offsite/Documents/plan.docx`),
      entry('/sites/tenant.example:/sites/Offsite:/drives', ['siteLibrary'], 403, `${HOST}/sites/Offsite`),
      entry('/me/insights/trending', ['activity'], 403),
      { ...entry('/drives/d2', ['sharedWithMe'], 403, 'fileEstimate'), part: 'value' },
      { part: 'drive', reason: 'refused' },
      'odd',
    ]);

    expect([refused, left]).toStrictEqual([[], []]);
  });

  it('an address that is no site address stays as it came', async () => {
    const { left } = await told([entry('/drives/d1', ['sharedWithMe'], 403, `${HOST}/Documents/plan.docx`), entry('/drives/d2', ['sharedWithMe'], 403, `${HOST}/sites?web=1`)]);

    expect(left).toEqual([{ places: [`${HOST}/Documents/plan.docx`, `${HOST}/sites?web=1`], archived: 0 }]);
  });

  it('the number of the sites that are locked or archived comes with it, also alone', async () => {
    expect((await told(undefined, { archivedExcluded: 3 })).left).toEqual([{ places: [], archived: 3 }]);
    expect((await told('odd', { archivedExcluded: '3' })).left).toStrictEqual([]);
  });
});
