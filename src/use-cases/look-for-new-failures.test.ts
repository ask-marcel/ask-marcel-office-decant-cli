import { describe, expect, it } from 'bun:test';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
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

type Logged = LoggerFake['calls'][number];
const warned = (event: string, meta: Readonly<Record<string, string>>): Logged => ({ level: 'warn', event, meta });
const unlisted = (kind: string, cause: string): Logged => warned('new-sources.unlisted', { kind, cause });

describe('a listing that fails', () => {
  it('keeps what was known of it, says its kind, and does not stop the others', async () => {
    const files = await afterFirst();
    const open = { ...NEW_TEAM, channels: { t1: [item('c1'), item('c2'), item('c3')] } };
    await lookAt(files, day(2), open);
    const { sources, logger } = await lookAt(files, day(3), { ...open, notebooks: { own: [item('n0'), item('n9')] }, failing: ['channels:t1', 'teams'] });

    expect(sources?.new.map(({ id }) => id)).toEqual(['t3', 'c3', 'n9']);
    expect(sources?.failed).toEqual(['team', 'group', 'channel']);
    expect(sources?.nextLookAt).toBe(day(4));
    expect(logger.calls).toEqual([unlisted('team', 'transient'), unlisted('group', 'permanent'), unlisted('channel', 'transient')]);
  });

  it('at the first look, its first answer later is not new', async () => {
    const files = await afterFirst(openWith({ failing: ['plans:g1', 'groups'] }));

    expect(await newOn(files, 2, FIRST)).toHaveLength(0);
    expect((await newOn(files, 3, openWith({ plans: { ...FIRST.plans, g1: [plan('p1', 'g1'), plan('p9', 'g1')] } }))).map(({ id }) => id)).toEqual(['p9']);
  });

  it('keeps the plans of a group when the groups fail, and asks for no plan', async () => {
    const files = await afterFirst();
    const open = openWith({ plans: { ...FIRST.plans, g1: [plan('p1', 'g1'), plan('p9', 'g1')] } });
    await lookAt(files, day(2), open);
    const { sources, calls } = await lookAt(files, day(3), { ...open, failing: ['groups'] });

    expect(sources?.new).toMatchObject([{ id: 'p9', parent: { kind: 'group', id: 'g1' } }]);
    expect(sources?.failed).toEqual(['group', 'site', 'plan']);
    expect(calls.filter((call) => call.startsWith('plans'))).toHaveLength(0);
    // The person left the group.
    expect(await newOn(files, 4, openWith({ groups: [item('t1'), item('t2')], plans: {} }))).toHaveLength(0);
  });

  it('of the site of a new team makes the team and its plans wait, by name, and the next look comes on the same day', async () => {
    const files = await afterFirst();
    const open = { ...NEW_TEAM, plans: { ...FIRST.plans, t3: [plan('p3', 't3')] }, sites: [...(FIRST.sites ?? []), site('s3', SITE_URL), site('s4')] };

    const { sources, calls, logger } = await lookAt(files, day(2), { ...open, failing: ['address:t3'] });
    expect(sources).toMatchObject({ new: [], waiting: [{ kind: 'team', ...item('t3') }], nextLookAt: day(2, '14:00:00') });
    // The site s4 waits too: it could be the one of the team.
    expect(sources?.failed).toEqual(['site', 'plan']);
    expect(calls).not.toContain('plans:t3');
    expect(logger.calls).toEqual([warned('new-sources.no-address', { cause: 'transient' })]);

    const later = await lookAt(files, day(2, '14:00:00'), open);
    expect(later.sources?.waiting).toHaveLength(0);
    expect(later.sources?.new).toMatchObject([
      { id: 't3', firstSeen: day(2, '14:00:00'), siteUrl: SITE_URL },
      { id: 's4', kind: 'site' },
      { id: 'p3', firstSeen: day(2, '14:00:00') },
    ]);
  });

  it('of the address of a team or a group that is not new makes nobody wait', async () => {
    const files = await afterFirst(openWith({ failing: ['address:t2'] }));
    const store = { ...STORE, sources: [...(STORE.sources ?? []), synced('team', 't4')] };
    const open = openWith({ teams: [...(FIRST.teams ?? []), item('t4')], groups: [...(FIRST.groups ?? []), item('t4')], failing: ['address:t2', 'address:t4'] });

    expect((await lookAt(files, day(2), open, store)).sources).toMatchObject({ new: [], waiting: [], failed: ['site'], nextLookAt: day(3) });
  });

  it('of the channels of one team keeps a new channel, when the groups gave an answer', async () => {
    const files = await afterFirst();
    const open = openWith({ channels: { t1: [item('c1'), item('c2'), item('c3')] } });
    await lookAt(files, day(2), open);

    expect((await newOn(files, 3, { ...open, failing: ['channels:t1'] })).map(({ id }) => id)).toEqual(['c3']);
  });

  it('of the teams makes a new team wait for the next look', async () => {
    const files = await afterFirst();
    const open = { ...NEW_TEAM, plans: { ...FIRST.plans, t3: [plan('p3', 't3')] } };
    const { sources, calls, logger } = await lookAt(files, day(2), { ...open, failing: ['teams'] });

    expect([sources?.new, calls.includes('plans:t3')]).toEqual([[], false]);
    expect(logger.calls).toEqual([unlisted('team', 'transient'), unlisted('group', 'permanent')]);
    expect((await newOn(files, 3, open)).map(({ id }) => id)).toEqual(['t3', 'p3']);
  });

  it('of one address asked later again keeps the address of an entry', async () => {
    const files = await afterFirst();
    await lookAt(files, day(2), NEW_TEAM);

    expect(await newOn(files, 3, { ...NEW_TEAM, failing: ['address:t3'] })).toMatchObject([{ id: 't3', siteUrl: SITE_URL }]);
  });

  it('for good, in one group, gives no warning and no failed kind, and the look is a whole one', async () => {
    const files = await afterFirst();
    const { sources, logger } = await lookAt(files, day(2), openWith({ refused: ['plans:g1'] }));

    expect(sources).toMatchObject({ failed: [], nextLookAt: day(3) });
    expect(logger.calls).toEqual([{ level: 'info', event: 'new-sources.unlisted', meta: { kind: 'plan', cause: 'permanent' } }]);
  });

  it('for good, in a list of its own, is said each time', async () => {
    const { sources, logger } = await lookAt(await afterFirst(), day(2), openWith({ refused: ['notebooks:own'] }));

    expect(sources?.failed).toEqual(['notebook']);
    expect(logger.calls).toEqual([unlisted('notebook', 'permanent')]);
  });

  it('a new team that has no site is named without one', async () => {
    expect(await newOn(await afterFirst(), 2, { ...NEW_TEAM, siteUrls: FIRST.siteUrls })).toEqual([{ ...item('t3'), kind: 'team', firstSeen: day(2), copy: ['--team', 't3'] }]);
  });
});

describe('the file of the new sources', () => {
  it.each([
    '{',
    '[]',
    '{ "version": 1 }',
    '{ "version": 1, "firstLook": {}, "known": 3 }',
    '{ "version": 0, "firstLook": {}, "known": [] }',
    '{ "version": "2", "firstLook": {}, "known": [] }',
    'null',
  ])('a damaged one (%s) makes the next look a first one', async (text) => {
    const files = createStoreFiles({ texts: { [FILE]: text } });
    const { sources, logger } = await lookAt(files, day(5), FIRST);

    expect(sources?.firstLook).toEqual({ at: day(5), notCopied: 9 });
    expect(logger.calls).toContainEqual(warned('new-sources.unreadable', { cause: 'damaged' }));
  });

  it.each([
    ['of a later version', createStoreFiles({ texts: { [FILE]: '{ "version": 2 }' } }), 'newer'],
    ['that cannot be read', createStoreFiles({ failReadWith: { kind: 'read-failed', path: FILE, message: 'no access' } }), 'read-failed'],
  ])('one %s stays as it is, and there is no look', async (_, files, cause) => {
    const { sources, calls, logger } = await lookAt(files, day(5), FIRST);

    expect([sources, calls, files.writeLog]).toEqual([undefined, [], []]);
    expect(logger.calls).toEqual([{ level: 'warn', event: 'new-sources.unreadable', meta: { cause } }]);
  });

  it('leaves out an entry that it cannot read, and keeps the rest', async () => {
    const good = { kind: 'team', id: 't9', name: 'Budget' };
    const parent = { kind: 'site', id: 's1', name: 'One' };
    const bad = [3, {}, { kind: 'mailbox', id: 'x', name: 'x' }, { kind: 'team', name: 'x' }, { kind: 'team', id: 'x' }];
    const text = JSON.stringify({
      version: 1,
      firstLook: { at: 5, notCopied: 'many' },
      new: [{ ...good, firstSeen: 7, siteUrl: 8, copy: ['--team', 9] }, { ...good, kind: 'library', id: 'd9', parent, copy: 'all' }, ...bad],
      never: 'nothing',
      known: [
        { ...good, parent: { kind: 'planet', id: 'x', name: 'x' } },
        { ...good, id: 't7', parent: { ...parent, id: 3 } },
        { ...good, id: 't6', parent: { ...parent, name: 3 } },
        ...bad,
        null,
      ],
      answered: { team: day(1), group: 4 },
      waiting: [good, ...bad],
      addresses: { t9: SITE_URL, t8: 8 },
      nextLookAt: 9,
      failed: ['plan', 'moon'],
    });

    expect((await readNewSources({ files: createStoreFiles({ texts: { [FILE]: text } }), logger: createLoggerFake(), kbRoot: 'kb' })) as unknown).toEqual({
      lookedAt: '',
      nextLookAt: '',
      firstLook: { at: '', notCopied: 0 },
      new: [
        { ...good, firstSeen: '', copy: ['--team'] },
        { ...good, kind: 'library', id: 'd9', parent, firstSeen: '' },
      ],
      waiting: [good],
      never: [],
      known: [good, { ...good, id: 't7' }, { ...good, id: 't6' }],
      answered: { team: day(1) },
      addresses: { t9: SITE_URL },
      failed: ['plan'],
    });
  });

  it('that cannot be written leaves the last answer, so nobody hears of a source that the next look names again', async () => {
    const kept = (await afterFirst()).written.get(FILE) ?? '';
    const files = createStoreFiles({ texts: { [FILE]: kept }, failWritesMatching: FILE });
    const { sources, logger } = await lookAt(files, day(2), NEW_TEAM);

    expect(sources).toMatchObject({ lookedAt: day(1), new: [] });
    expect(logger.calls).toEqual([{ level: 'warn', event: 'new-sources.unwritten', meta: { cause: 'write-failed' } }]);
  });
});
