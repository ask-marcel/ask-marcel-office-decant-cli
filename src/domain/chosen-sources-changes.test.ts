import { describe, expect, it } from 'bun:test';
import {
  CHOSEN_FILE,
  NOTHING_CHOSEN,
  askedLike,
  changedSource,
  datedOn,
  isDone,
  isResting,
  justLostAccess,
  missingOfAsked,
  missingOfSource,
  notebookOf,
  planOf,
  refusedOn,
  siteOf,
  sourceOfKey,
  withAsked,
  withListed,
  withSource,
  withoutAsked,
  withoutPeople,
  withoutSource,
} from './chosen-sources.ts';
import type { Asked, Chosen, ChosenSource } from './chosen-sources.ts';
import { sourceKey } from './sync-state.ts';

const [DAY_1, DAY_2, DAY_3, DAY_4] = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15'];
const DAYS = [DAY_1, DAY_2, DAY_3];
const SALES: ChosenSource = { kind: 'team', id: 'team-1', name: 'Sales' };
const NORTH: ChosenSource = { kind: 'group', id: 'group-1', name: 'North' };
const PEOPLE: ChosenSource = { kind: 'people', id: 'people', name: 'People' };
const GENERAL = { id: 'channel-1', name: 'General' };
const DEALS = { id: 'channel-2', name: 'Deals' };
const EVERY_PLAN: Asked = { kind: 'plan', name: 'every plan', ask: { every: ['plan'] } };
const EVERY_TEAM: Asked = { kind: 'team', name: 'every team', ask: { every: ['team'] } };
const BOTH: Chosen = { sources: [SALES, NORTH], asked: [EVERY_PLAN, EVERY_TEAM] };

describe('a source without access', () => {
  it('rests for the day on which it was asked for, and not on the next one', () => {
    const denied = { refused: DAYS, asked: DAY_3 };

    expect([isResting(denied, DAY_3), isResting(denied, DAY_4), isResting({ refused: DAYS }, DAY_3)]).toEqual([true, false, false]);
  });

  it('is one only after three different days: before that it never rests', () => {
    expect(isResting({ refused: [DAY_1, DAY_2], asked: DAY_3 }, DAY_3)).toBe(false);
    expect(isResting({}, DAY_3)).toBe(false);
  });

  it('counts a day one time, and keeps its three days when it is refused again later', () => {
    expect(refusedOn(refusedOn({}, DAY_1), DAY_1)).toEqual({ refused: [DAY_1], asked: DAY_1 });
    expect(refusedOn({ refused: DAYS, asked: DAY_3 }, DAY_4)).toEqual({ refused: DAYS, asked: DAY_4 });
  });

  it('is told by the refusal that is the last of the three, and by no other one', () => {
    const [two, three] = [{ refused: [DAY_1, DAY_2] }, { refused: DAYS }];

    expect([justLostAccess(two, three), justLostAccess({}, two), justLostAccess(three, three)]).toEqual([true, false, false]);
  });
});

describe('a change of what was chosen', () => {
  it('touches the one source it is for', () => {
    const key = sourceKey(NORTH);
    const renamed = changedSource(BOTH, key, (source) => ({ ...source, name: 'South' }));

    expect(sourceOfKey(BOTH, key)).toEqual(NORTH);
    expect(renamed).toEqual({ ...BOTH, sources: [SALES, { ...NORTH, name: 'South' }] });
    expect(withoutSource(BOTH, key)).toEqual({ ...BOTH, sources: [SALES] });
  });

  it('touches the one list it is for', () => {
    const later = { ...EVERY_TEAM, reason: 'HTTP 429' };

    expect(askedLike(BOTH, { ask: { every: ['team'] } })).toEqual(EVERY_TEAM);
    expect(askedLike(BOTH, { ask: { every: ['site'] } })).toBeUndefined();
    expect(withAsked(BOTH, later)).toEqual({ ...BOTH, asked: [EVERY_PLAN, later] });
    expect(withAsked({ ...BOTH, asked: [EVERY_PLAN] }, EVERY_TEAM)).toEqual(BOTH);
    expect(withoutAsked(BOTH, EVERY_TEAM)).toEqual({ ...BOTH, asked: [EVERY_PLAN] });
  });

  it('takes a source that is chosen again in its own place, with the day of its first choice', () => {
    const held = { ...SALES, since: DAY_1, refused: [DAY_1], asked: DAY_1, reason: 'HTTP 429' };

    expect(withSource({ ...BOTH, sources: [held, NORTH] }, { ...SALES, since: DAY_2 })).toEqual({ ...BOTH, sources: [held, NORTH] });
    expect(withSource(BOTH, { ...NORTH, id: 'group-2' }).sources).toHaveLength(3);
  });

  it('starts the days again for one that had no access', () => {
    const [again] = withSource({ sources: [{ ...SALES, refused: DAYS, asked: DAY_3, reason: 'HTTP 403' }], asked: [] }, SALES).sources;

    expect([again?.refused, again?.asked, again?.reason]).toEqual([undefined, undefined, undefined]);
  });

  it('gives each entry the day of today, and leaves the day of an older one', () => {
    const dated = datedOn({ sources: [SALES, { ...NORTH, since: DAY_1 }], asked: [EVERY_PLAN, { ...EVERY_TEAM, since: DAY_1 }] }, DAY_2);

    expect(dated).toEqual({
      sources: [
        { ...SALES, since: DAY_2 },
        { ...NORTH, since: DAY_1 },
      ],
      asked: [
        { ...EVERY_PLAN, since: DAY_2 },
        { ...EVERY_TEAM, since: DAY_1 },
      ],
    });
  });

  it('never keeps the people directory for a later run', () => {
    expect(withoutPeople({ ...BOTH, sources: [PEOPLE, SALES] })).toEqual({ ...BOTH, sources: [SALES] });
  });
});

describe('the channels of a team', () => {
  it('that are chosen at two times are all kept, and one that is chosen twice keeps its days', () => {
    const held = { ...SALES, parts: [{ ...GENERAL, refused: [DAY_1], asked: DAY_1 }, DEALS] };

    expect(withSource({ sources: [held], asked: [] }, { ...SALES, parts: [GENERAL] }).sources[0]?.parts).toEqual([DEALS, { ...GENERAL, refused: [DAY_1], asked: DAY_1 }]);
    expect(withSource({ sources: [SALES], asked: [] }, { ...SALES, parts: [GENERAL] }).sources[0]?.parts).toEqual([GENERAL]);
  });

  it('that a list gave go into a source that nobody had written down', () => {
    expect(withListed({ ...BOTH, sources: [NORTH] }, SALES, [GENERAL])).toEqual({ ...BOTH, sources: [NORTH, { ...SALES, parts: [GENERAL] }] });
    expect(withListed(BOTH, SALES, [GENERAL])).toEqual({ ...BOTH, sources: [{ ...SALES, parts: [GENERAL] }, NORTH] });
  });

  it('leave nothing to wait for when the last one came and no list is still to be read', () => {
    expect(isDone({ ...SALES, parts: [] })).toBe(true);
    expect([isDone(SALES), isDone({ ...SALES, parts: [GENERAL] }), isDone({ ...SALES, parts: [], unlisted: true })]).toEqual([false, false, false]);
  });

  it('are named one after the other, and two of one name one time', () => {
    expect(missingOfSource({ ...SALES, parts: [GENERAL, DEALS, { ...GENERAL, id: 'channel-3' }] })).toEqual(['Sales (General, Deals)']);
  });
});

describe('a list that is still to be read', () => {
  it('is missing as a whole, or for the groups that are named', () => {
    expect(missingOfAsked(EVERY_PLAN)).toEqual(['every plan']);
    expect(missingOfAsked({ ...EVERY_PLAN, of: [GENERAL] })).toEqual(['every plan (General)']);
    expect(missingOfAsked({ ...EVERY_PLAN, of: [] })).toStrictEqual([]);
    expect(missingOfAsked({ ...EVERY_PLAN, of: [{ ...GENERAL, refused: DAYS }] })).toStrictEqual([]);
  });
});

describe('an entry, given to the sync of its kind', () => {
  it('has the fields of a plan, a notebook and a site, with no text for an address or a group that is not known', () => {
    const [webUrl, site] = ['https://tenant.example/x', { id: 'site-1', name: 'Projects' }];

    expect(planOf({ kind: 'plan', id: 'plan-1', name: 'Board', groupId: 'group-1' })).toEqual({ id: 'plan-1', title: 'Board', groupId: 'group-1' });
    expect(planOf({ kind: 'plan', id: 'plan-1', name: 'Board' }).groupId).toBe('');
    expect(notebookOf({ kind: 'notebook', id: 'book-1', name: 'Notes', webUrl, site })).toEqual({ id: 'book-1', name: 'Notes', webUrl, site });
    expect(notebookOf({ kind: 'notebook', id: 'book-1', name: 'Notes' }).webUrl).toBe('');
    expect(siteOf({ ...site, webUrl })).toEqual({ ...site, webUrl });
    expect(siteOf(site).webUrl).toBe('');
  });
});

describe('a copy for which nothing was chosen', () => {
  it('has a file of a fixed name, and no entry', () => {
    expect([CHOSEN_FILE, NOTHING_CHOSEN]).toEqual(['.chosen-sources.json', { sources: [], asked: [] }]);
  });
});
