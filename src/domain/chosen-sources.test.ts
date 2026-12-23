import { describe, expect, it } from 'bun:test';
import { hasNoAccess, missingOfAsked, missingOfSource, parseChosen, refusedOn, serializeChosen, withAsked, withSource } from './chosen-sources.ts';
import type { Asked, Chosen, ChosenSource } from './chosen-sources.ts';
import type { Result } from './result.ts';

const DAYS = ['2026-10-12', '2026-10-13', '2026-10-14'];
const SALES: ChosenSource = {
  ...{ kind: 'team', id: 'team-1', name: 'Sales', since: '2026-10-12', reason: 'failed at listChannels: HTTP 429' },
  parts: [
    { id: 'channel-1', name: 'General', reason: 'its posts could not be listed: HTTP 429' },
    { id: 'channel-2', name: 'Deals', refused: DAYS, asked: '2026-10-15' },
  ],
};
const SITE: ChosenSource = { kind: 'site', id: 'site-1', name: 'Offsite', webUrl: 'https://contoso.example/sites/offsite', wanted: ['Documents'], open: true };
const CHATS: ChosenSource = { kind: 'chats', id: 'me', name: 'Chats', follow: { all: true } };
const ONE_CHAT: ChosenSource = { kind: 'chats', id: 'one', name: 'Chats', follow: { chat: 'Lunch' } };
const PLAN: ChosenSource = { kind: 'plan', id: 'plan-1', name: 'Board', groupId: 'group-1', refused: ['2026-10-12'], asked: '2026-10-12' };
const NOTEBOOK: ChosenSource = { kind: 'notebook', id: 'book-1', name: 'Notes', site: { id: 'site-1', name: 'Offsite' } };
const EVERY_PLAN: Asked = { kind: 'plan', name: 'every plan', since: '2026-10-12', ask: { every: ['plan'] }, of: [{ id: 'group-1', name: 'North' }] };
const ONE_SITE: Asked = { kind: 'site', name: 'the site Offsite', ask: { site: 'Offsite', chats: true }, open: true, reason: 'failed at listSites: HTTP 503' };
const WHOLE: Chosen = { sources: [SALES, SITE, CHATS, ONE_CHAT, PLAN, NOTEBOOK], asked: [EVERY_PLAN, ONE_SITE] };

const message = (parsed: Result<Chosen, { readonly message: string }>): string => (parsed.ok ? 'read' : parsed.error.message);

const stored = (over: Readonly<Record<string, unknown>>): string => JSON.stringify({ version: 1, sources: [], asked: [], ...over });

describe('the file of what was chosen', () => {
  it('gives back every field of every entry it was written from, with its version', () => {
    const text = serializeChosen(WHOLE);

    expect(parseChosen(text)).toEqual({ ok: true, value: WHOLE });
    expect(JSON.parse(text)).toMatchObject({ version: 1 });
  });

  for (const [what, text, said] of [
    ['no JSON', '{ "version": 1', 'it is not JSON'],
    ['another version', stored({ version: 2 }), 'it has another form than this version writes'],
    ['no list of sources', stored({ sources: undefined }), 'it has another form than this version writes'],
    ['no list of what was asked', stored({ asked: 'all' }), 'it has another form than this version writes'],
    ['a list at the top', '[]', 'it has another form than this version writes'],
    ['a source with no id', stored({ sources: [{ kind: 'team', name: 'Sales' }] }), 'one of its entries is not whole'],
    ['a kind nobody knows', stored({ sources: [{ kind: 'fax', id: '1', name: 'Fax' }] }), 'one of its entries is not whole'],
    [
      'a channel with no id',
      stored({ sources: [{ kind: 'team', id: '1', name: 'Sales', parts: [{ id: 'a', name: 'General' }, { name: 'Deals' }] }] }),
      'one of its entries is not whole',
    ],
    ['channels that are no list', stored({ sources: [{ kind: 'team', id: '1', name: 'Sales', parts: 'General' }] }), 'one of its entries is not whole'],
    ['a list with nothing asked', stored({ asked: [{ kind: 'todo', name: 'every To Do list', ask: {} }] }), 'one of its entries is not whole'],
    ['a list with no name', stored({ asked: [{ kind: 'todo', ask: { every: ['todo'] } }] }), 'one of its entries is not whole'],
    ['a group with no name', stored({ asked: [{ kind: 'plan', name: 'every plan', ask: { every: ['plan'] }, of: [{ id: 'group-1' }] }] }), 'one of its entries is not whole'],
  ] as const) {
    it(`is refused with ${what}, so nothing chosen is lost without a word`, () => {
      expect(message(parseChosen(text))).toBe(said);
    });
  }
});

describe('what is still missing', () => {
  it('names the channels that are missing, and not one without access', () => {
    expect(missingOfSource(SALES)).toEqual(['Sales (General)']);
  });

  it('is nothing for a source whose missing channels all have no access', () => {
    expect(missingOfSource({ ...SALES, parts: SALES.parts?.slice(1) })).toStrictEqual([]);
  });

  it('is a source or a list until it was refused on three different days', () => {
    const twice = refusedOn(refusedOn(refusedOn(PLAN, '2026-10-12'), '2026-10-13'), '2026-10-13');

    expect([hasNoAccess(twice), missingOfSource(twice)]).toEqual([false, ['Board']]);
    expect(missingOfSource(refusedOn(twice, '2026-10-14'))).toStrictEqual([]);
    expect(missingOfAsked(DAYS.reduce(refusedOn, ONE_SITE))).toStrictEqual([]);
  });

  it('names the groups whose plans are missing', () => {
    expect(missingOfAsked(EVERY_PLAN)).toEqual(['every plan (North)']);
  });
});

describe('a source chosen again', () => {
  const again: ChosenSource = { kind: 'team', id: 'team-1', name: 'Sales', parts: [{ id: 'channel-2', name: 'Deals' }] };

  it('keeps its first day, its other channels, and starts the days of one without access again', () => {
    expect(withSource({ sources: [SALES], asked: [] }, again).sources).toEqual([
      { ...SALES, refused: undefined, asked: undefined, parts: [SALES.parts?.[0] ?? again, { id: 'channel-2', name: 'Deals' }] },
    ]);
  });

  it('keeps the days it was refused on, until it has no access', () => {
    const chosen = (held: ChosenSource): ChosenSource | undefined => withSource({ sources: [held], asked: [] }, { kind: 'plan', id: 'plan-1', name: 'Board' }).sources[0];

    expect(chosen(PLAN)?.refused).toEqual(['2026-10-12']);
    expect(chosen({ ...PLAN, refused: DAYS })?.refused).toBeUndefined();
  });

  it('is one entry when the same list is asked for twice', () => {
    expect(withAsked({ sources: [], asked: [EVERY_PLAN, ONE_SITE] }, { ...EVERY_PLAN, of: undefined }).asked.map((one) => one.of)).toEqual([undefined, undefined]);
  });
});
