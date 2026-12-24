import { describe, expect, it } from 'bun:test';
import { parseChosen } from './chosen-sources.ts';

// Only this tool writes the file, so a value of another form was damaged. The run stops and says so: read without it,
// a choice would be another one, for example every library in place of the two that were named.
const TEAM = { kind: 'team', id: 'team-1', name: 'Sales' };
const EVERY_PLAN = { kind: 'plan', name: 'every plan', ask: { every: ['plan'] } };
const PART = { id: 'part-1', name: 'General' };

const read = (sources: ReadonlyArray<unknown>, asked: ReadonlyArray<unknown> = []): string => {
  const parsed = parseChosen(JSON.stringify({ version: 1, sources, asked }));
  return parsed.ok ? 'read' : parsed.error.message;
};
const NOT_WHOLE = 'one of its entries is not whole';

describe('a damaged value in the file of what was chosen', () => {
  it.each<[string, unknown]>([
    ...['webUrl', 'groupId', 'since', 'asked', 'reason'].map((field): [string, unknown] => [field, 7]),
    ['refused', '2026-10-12'],
    ['refused', ['2026-10-12', 7]],
    ['wanted', 'Documents'],
    ['wanted', ['Documents', null]],
    ['open', 'true'],
    ['unlisted', 1],
    ['follow', 'all'],
    ['follow', null],
    ['follow', { all: 'yes' }],
    ['follow', { chat: 7 }],
    ['site', 'site-1'],
    ['site', { id: 'site-1' }],
    ['site', { name: 'Offsite' }],
    ['parts', { 0: PART }],
    ['parts', [PART, 'Deals']],
    ['parts', [PART, null]],
    ['parts', [{ ...PART, asked: 7 }]],
    ['parts', [{ ...PART, refused: 'often' }]],
    ['parts', [{ ...PART, reason: false }]],
  ])('in %s of a source, %j, is not passed over', (field, value) => {
    expect(read([TEAM, { ...TEAM, [field]: value }])).toBe(NOT_WHOLE);
  });

  it.each<[string, unknown]>([
    ['since', 7],
    ['reason', 7],
    ['open', 'true'],
    ['of', 'North'],
    ['of', [PART, { id: 'group-2' }]],
    ['name', 7],
    ['kind', 'fax'],
    ['kind', undefined],
    ['ask', undefined],
    ['ask', 'plan'],
    ['ask', ['plan']],
    ['ask', { every: ['plan', 7] }],
    ['ask', { every: ['plan'], people: false }],
    ['ask', { every: ['plan'], plan: null }],
  ])('in %s of a list, %j, is not passed over', (field, value) => {
    expect(read([], [EVERY_PLAN, { ...EVERY_PLAN, [field]: value }])).toBe(NOT_WHOLE);
  });

  it.each([[null], ['Sales'], [[TEAM]]])('that stands for a whole entry, %j, is not passed over', (entry) => {
    expect([read([entry]), read([], [entry])]).toEqual([NOT_WHOLE, NOT_WHOLE]);
  });

  it.each([[null], [7], ['{}']])('that stands for the whole file, %j, stops the run too', (raw) => {
    const parsed = parseChosen(JSON.stringify(raw));

    expect(parsed).toEqual({ ok: false, error: { kind: 'malformed', message: 'it has another form than this version writes' } });
  });

  it('is told from a field that is left out, and from one of a later version', () => {
    expect(read([TEAM, { ...TEAM, follow: {}, parts: [], wanted: [], colour: 7 }], [EVERY_PLAN, { ...EVERY_PLAN, of: [], ask: { chats: true, chat: 'Lunch' } }])).toBe('read');
  });
});

// What the versions before this check wrote, in each form that a run of theirs could leave: none of it is damaged.
describe('a file that an earlier version wrote', () => {
  const DAYS = { refused: ['2026-10-12'], asked: '2026-10-12', reason: 'failed at listDrives: HTTP 403' };
  const SITE = { id: 'site-1', name: 'Projects' };

  it.each<[string, unknown]>([
    ['the mailbox', { kind: 'mailbox', id: 'me', name: 'Mailbox', since: '2026-10-12' }],
    ['the people directory', { kind: 'people', id: 'people', name: 'People', since: '2026-10-12' }],
    ['every chat', { kind: 'chats', id: 'me', name: 'Chats', follow: { all: true } }],
    ['one chat', { kind: 'chats', id: 'me#Lunch', name: 'Chats (Lunch)', follow: { chat: 'Lunch' } }],
    ['chats as they were followed before', { kind: 'chats', id: 'me', name: 'Chats', follow: {} }],
    ['a site with no address, and libraries that were named', { kind: 'site', ...SITE, webUrl: '', wanted: ['drive-1'], open: true, ...DAYS }],
    ['a team with channels, and a list to read', { kind: 'team', id: 'team-1', name: 'Sales', parts: [{ ...PART, ...DAYS }, PART], unlisted: true }],
    ['a notebook of a site', { kind: 'notebook', id: 'book-1', name: 'Notes', webUrl: '', site: SITE }],
    ['a notebook of no site', { kind: 'notebook', id: 'book-1', name: 'Notes', webUrl: '' }],
    ['a plan of no group', { kind: 'plan', id: 'plan-1', name: 'Board', groupId: '' }],
  ])('is read whole with %s', (_what, entry) => {
    expect(parseChosen(JSON.stringify({ version: 1, sources: [entry], asked: [] }))).toEqual({ ok: true, value: { sources: [entry], asked: [] } } as ReturnType<
      typeof parseChosen
    >);
  });

  it.each<[Record<string, unknown>]>([
    [{ siteUrl: 'https://tenant.example/sites/x', driveIds: ['drive-1'] }],
    [{ siteId: '' }],
    [{ onedrive: true }],
    [{ groupId: 'North' }],
    [{ todoListId: 'Tasks' }],
    [{ every: ['loop'] }],
  ])('is read whole with the list asked for by %j', (ask) => {
    const entry = { kind: 'site', name: 'x', ask, open: true, of: [{ ...PART, ...DAYS }], since: '2026-10-12', ...DAYS };

    expect(parseChosen(JSON.stringify({ version: 1, sources: [], asked: [entry] }))).toEqual({ ok: true, value: { sources: [], asked: [entry] } } as ReturnType<
      typeof parseChosen
    >);
  });
});
