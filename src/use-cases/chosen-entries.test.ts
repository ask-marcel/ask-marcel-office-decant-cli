import { describe, expect, it } from 'bun:test';
import type { ChosenSource } from '../domain/chosen-sources.ts';
import { siteListPart } from '../domain/site-list-part.ts';
import { askedOfShort, entriesOf, isAtRest, mergedShort, ofThese, sourceKindOf } from './chosen-entries.ts';
import { refusedStep } from './refused-step.ts';
import type { RunSyncInput, Sources } from './run-sync.ts';

const INPUT: RunSyncInput = { command: 'sync', driveIds: [], maxBytes: 1, concurrency: 1, dryRun: false };
const NOTHING: Sources = { sites: [], groups: [], todoLists: [], teams: [], notebooks: [], lists: [], plans: [], standing: [] };
const SITE = { id: 'site-1', name: 'Projects', webUrl: 'https://tenant.example/sites/projects' };
const OTHER_SITE = { id: 'site-2', name: 'Archive' };
const NORTH = { id: 'group-1', name: 'North' };
const SOUTH = { id: 'group-2', name: 'South' };
const NOTES = { id: 'book-1', name: 'Notes', webUrl: 'https://tenant.example/notes', site: SITE };
const DIARY = { ...NOTES, id: 'book-2', site: OTHER_SITE };
const LOOSE = { ...NOTES, id: 'book-3', site: undefined };
const BOARD = { id: 'plan-1', title: 'Board', groupId: 'group-1' };
const BUDGET = { id: 'plan-2', title: 'Budget', groupId: 'group-2' };

const chats = (input: Partial<RunSyncInput>): ChosenSource | undefined => entriesOf({ ...NOTHING, standing: ['chats'] }, { ...INPUT, ...input })[0];

describe('what a person chose, as it is written down', () => {
  it('has each source with what its sync needs, in the order a run takes them', () => {
    const everything: Sources = {
      ...{ sites: [SITE], groups: [{ ...NORTH, mail: 'north@example.com' }], todoLists: [{ id: 'list-1', name: 'Tasks' }], teams: [{ id: 'team-1', name: 'Sales' }] },
      ...{ notebooks: [NOTES], lists: [SITE], plans: [BOARD], standing: ['chats', 'people', 'calendar', 'mailbox'] },
    };

    expect(entriesOf(everything, INPUT)).toEqual([
      { kind: 'site', ...SITE },
      { kind: 'group', ...NORTH },
      { kind: 'todo', id: 'list-1', name: 'Tasks' },
      { kind: 'team', id: 'team-1', name: 'Sales' },
      { kind: 'notebook', ...NOTES },
      { kind: 'lists', ...SITE },
      { kind: 'plan', id: 'plan-1', name: 'Board', groupId: 'group-1' },
      expect.objectContaining({ kind: 'mailbox', name: 'Mailbox' }),
      expect.objectContaining({ kind: 'calendar', name: 'Calendar' }),
      expect.objectContaining({ kind: 'people', name: 'People' }),
      expect.objectContaining({ kind: 'chats', name: 'Chats', follow: {} }),
    ]);
  });

  it('keeps the libraries that were named with their site', () => {
    const sites = [SITE];

    expect(entriesOf({ ...NOTHING, sites }, { ...INPUT, driveIds: ['drive-1'] })[0]).toEqual({ kind: 'site', ...SITE, wanted: ['drive-1'] });
    expect(entriesOf({ ...NOTHING, sites }, INPUT)[0]).not.toHaveProperty('wanted');
  });

  it('keeps one chat that is named as an entry of its own, beside every chat', () => {
    const every = chats({ chats: true });
    const lunch = chats({ chat: 'Lunch' });

    expect([every?.follow, every?.name]).toEqual([{ all: true }, 'Chats']);
    expect([lunch?.follow, lunch?.name]).toEqual([{ chat: 'Lunch' }, 'Chats (Lunch)']);
    expect(lunch?.id).toBe(`${every?.id}#Lunch`);
    expect(chats({ chats: true, chat: 'Lunch' })).toEqual({ ...every, follow: { all: true, chat: 'Lunch' } } as ChosenSource);
  });
});

describe('the lists that came short', () => {
  it('are one entry for each kind, and a kind whose whole list was refused lacks everything', () => {
    const short = mergedShort([{ kind: 'plan', of: [NORTH] }, { kind: 'notebook', of: [SITE] }, { kind: 'plan', of: [SOUTH] }, { kind: 'notebook' }]);

    expect(short).toStrictEqual([{ kind: 'plan', of: [NORTH, SOUTH] }, { kind: 'notebook' }]);
  });

  it.each([
    ['site', 'every site', 'site'],
    ['loop', 'every Loop workspace', 'site'],
    ['team', 'every team', 'team'],
    ['group', 'every group inbox', 'group'],
    ['todo', 'every To Do list', 'todo'],
    ['notebook', 'every notebook', 'notebook'],
    ['lists', 'the lists of every site', 'lists'],
    ['plan', 'every plan', 'plan'],
  ] as const)('of the kind %s are asked for again as "%s"', (kind, name, sourceKind) => {
    expect(askedOfShort({ kind })).toStrictEqual({ kind: sourceKind, name, ask: { every: [kind] } });
    expect(sourceKindOf(kind)).toBe(sourceKind);
  });

  it('name the groups that owe theirs', () => {
    expect(askedOfShort({ kind: 'plan', of: [NORTH] })).toStrictEqual({ kind: 'plan', name: 'every plan', ask: { every: ['plan'] }, of: [NORTH] });
  });

  it('rest for the day as a whole, or when each group of them does', () => {
    const denied = { refused: ['2026-10-12', '2026-10-13', '2026-10-14'], asked: '2026-10-14' };
    const every = askedOfShort({ kind: 'plan' });
    const rests = (of: Parameters<typeof askedOfShort>[0]['of']): boolean => isAtRest({ ...every, of }, '2026-10-14');

    expect([isAtRest({ ...every, ...denied }, '2026-10-14'), isAtRest(every, '2026-10-14')]).toEqual([true, false]);
    expect([rests([{ ...NORTH, ...denied }]), rests([{ ...NORTH, ...denied }, SOUTH]), rests([SOUTH])]).toEqual([true, false, false]);
  });
});

describe('a list that is read again', () => {
  const FOUND: Sources = { ...NOTHING, sites: [SITE], plans: [BOARD, BUDGET], notebooks: [NOTES, DIARY, LOOSE] };

  it('gives only what is of the groups and sites that owed theirs', () => {
    expect(ofThese(FOUND, [SOUTH, OTHER_SITE])).toEqual({ ...FOUND, plans: [BUDGET], notebooks: [DIARY] });
  });

  it('gives everything when the whole list was owed, or a part of the list of sites', () => {
    expect(ofThese(FOUND, undefined)).toEqual(FOUND);
    expect(ofThese(FOUND, [SOUTH, siteListPart('/me/drives', 'your OneDrive')])).toEqual(FOUND);
  });
});

describe('a step that Microsoft refused', () => {
  it('keeps the status when there was one, and says nothing of it when there was none', () => {
    expect(refusedStep('listTasks', { kind: 'permanent', status: 403, message: 'HTTP 403' })).toStrictEqual({
      ok: false,
      error: { step: 'listTasks', cause: 'permanent', message: 'HTTP 403', status: 403 },
    });
    expect(refusedStep('listTasks', { kind: 'throttled', message: 'busy' })).toStrictEqual({ ok: false, error: { step: 'listTasks', cause: 'throttled', message: 'busy' } });
  });
});
