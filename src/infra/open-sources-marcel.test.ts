import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { DriveReaderError } from '../use-cases/ports/drive-reader.ts';
import type { OpenSourcesReader } from '../use-cases/ports/open-sources-reader.ts';
import { createOpenSourcesFromCall } from './open-sources-marcel.ts';

type Call = readonly [string, Record<string, string>];

const REFUSED: DriveReaderError = { kind: 'permanent', status: 403, message: 'refused' };

// Answers each call with the next answer; with none left, the call is refused.
const readerWith = (...answers: ReadonlyArray<unknown>): { readonly reader: OpenSourcesReader; readonly calls: Array<Call> } => {
  const [calls, left]: [Array<Call>, Array<unknown>] = [[], [...answers]];
  const reader = createOpenSourcesFromCall(async (name, params) => {
    calls.push([name, params]);
    return left.length === 0 ? err(REFUSED) : ok(left.shift());
  });
  return { reader, calls };
};

const link = (page: number): string => `https://graph.microsoft.com/v1.0/next?%24skiptoken=${page}`;

type List = (reader: OpenSourcesReader) => Promise<unknown>;

const LISTINGS: ReadonlyArray<readonly [string, List, Call, unknown, unknown]> = [
  ['teams', async (reader) => reader.teams(), ['list-joined-teams', {}], { id: 'a', displayName: 'A' }, { id: 'a', name: 'A' }],
  ['channels', async (reader) => reader.channels('t1'), ['list-team-channels', { teamId: 't1' }], { id: 'a', displayName: 'A' }, { id: 'a', name: 'A' }],
  ['own plans', async (reader) => reader.plans(), ['list-planner-plans', {}], { id: 'a', title: 'A', owner: 'g1' }, { id: 'a', name: 'A', groupId: 'g1' }],
  [
    'plans of a group',
    async (reader) => reader.plans('g1'),
    ['list-group-planner-plans', { groupId: 'g1' }],
    { id: 'a', title: 'A', owner: 'g1' },
    { id: 'a', name: 'A', groupId: 'g1' },
  ],
  ['libraries', async (reader) => reader.libraries('s1'), ['list-sharepoint-site-drives', { siteId: 's1' }], { id: 'a', name: 'A' }, { id: 'a', name: 'A' }],
  ['own notebooks', async (reader) => reader.notebooks(), ['list-onenote-notebooks', {}], { id: 'a', displayName: 'A' }, { id: 'a', name: 'A' }],
  [
    'notebooks of a site',
    async (reader) => reader.notebooks('s1'),
    ['list-sharepoint-site-onenote-notebooks', { siteId: 's1' }],
    { id: 'a', displayName: 'A' },
    { id: 'a', name: 'A' },
  ],
];

describe('listing what a person can open through the ask-marcel library', () => {
  it.each(LISTINGS)('%s are read to the last page, and an entry with no id is left out', async (_, list, call, raw, item) => {
    const { reader, calls } = readerWith(
      { value: [raw, { name: 'no id' }], '@odata.nextLink': link(2) },
      { value: [{ ...(raw as object), id: 'b' }], '@odata.nextLink': link(2) },
      { value: [] }
    );

    expect(await list(reader)).toEqual({ ok: true, value: [item, { ...(item as object), id: 'b' }] });
    // A link that points at a page read before ends the listing.
    expect(calls).toEqual([call, ['next-page', { url: 'https://graph.microsoft.com/v1.0/next?$skiptoken=2' }]]);
  });

  it.each(LISTINGS)('%s with a page that is refused give the error, and not the pages before it', async (_, list, _call, raw) => {
    const { reader } = readerWith({ value: [raw], '@odata.nextLink': link(2) });

    expect(await list(reader)).toEqual({ ok: false, error: REFUSED });
  });

  it('a team with no name has its id for a name', async () => {
    expect(await readerWith({ value: [{ id: 'a' }] }).reader.teams()).toEqual({ ok: true, value: [{ id: 'a', name: 'a' }] });
  });

  it('the groups of every page are the Microsoft 365 groups with an inbox', async () => {
    const group = (id: string, groupTypes: ReadonlyArray<string>): object => ({ id, displayName: `Group ${id}`, mail: `${id}@contoso.com`, groupTypes });
    const { reader, calls } = readerWith({ value: [group('a', ['Unified']), group('b', [])], '@odata.nextLink': link(2) }, { value: [group('c', ['Unified'])] });

    expect(await reader.groups()).toEqual({
      ok: true,
      value: [
        { id: 'a', name: 'Group a' },
        { id: 'c', name: 'Group c' },
      ],
    });
    expect(calls.map(([name]) => name)).toEqual(['list-my-memberships', 'next-page']);
  });

  it('the site of a group is the address above its library, which is asked for that group alone', async () => {
    const { reader, calls } = readerWith({ id: 'd1', webUrl: 'https://contoso.sharepoint.com/sites/budget/Shared%20Documents' }, { id: 'd2' });

    expect(await reader.siteUrlOf('g/1')).toEqual({ ok: true, value: 'https://contoso.sharepoint.com/sites/budget' });
    expect(await reader.siteUrlOf('g2')).toEqual({ ok: true, value: undefined });
    expect(calls).toEqual([
      ['next-page', { url: 'https://graph.microsoft.com/v1.0/groups/g%2F1/drive' }],
      ['next-page', { url: 'https://graph.microsoft.com/v1.0/groups/g2/drive' }],
    ]);
  });

  it('a group whose files are refused has no site, and one that did not answer is an error', async () => {
    const busy: DriveReaderError = { kind: 'throttled', message: 'later' };

    expect(await readerWith().reader.siteUrlOf('g1')).toEqual({ ok: true, value: undefined });
    expect(await createOpenSourcesFromCall(async () => err(busy)).siteUrlOf('g1')).toEqual({ ok: false, error: busy });
  });

  it('the sites are the ones of the index, as the picker names them', async () => {
    const budget = { id: 's1', displayName: 'Budget', webUrl: 'https://contoso.sharepoint.com/sites/budget' };
    const { reader, calls } = readerWith({ value: [budget, { displayName: 'no id' }] });

    expect(await reader.sites()).toEqual({ ok: true, value: [{ id: 's1', name: 'Budget', webUrl: budget.webUrl }] });
    expect(calls).toEqual([['search-all-accessible-sites', { query: '*' }]]);
  });

  it('an index that is read in part is an error, as a refused one is', async () => {
    expect(await readerWith({ value: [], truncated: true }).reader.sites()).toMatchObject({ ok: false, error: { kind: 'permanent' } });
    expect(await readerWith().reader.sites()).toEqual({ ok: false, error: REFUSED });
    expect(await readerWith(null).reader.sites()).toEqual({ ok: true, value: [] });
  });
});
