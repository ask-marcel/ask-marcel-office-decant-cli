import { describe, expect, it } from 'bun:test';
import { pickerView as VIEW } from '../composition/picker-view.ts';
import { err, ok } from '../domain/result.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { LISTED, SITE, TODAY, runWith } from '../test-helpers/run-sync-world.ts';
import type { DriveReaderError } from './ports/drive-reader.ts';
import type { RunSyncDeps, RunSyncInput } from './run-sync.ts';

const DENIED: DriveReaderError = { kind: 'permanent', status: 403, message: 'access denied' };
const MISSING: DriveReaderError = { kind: 'permanent', status: 404, message: 'not here' };
const LOCKED: DriveReaderError = { kind: 'protected', message: 'protected' };
const NORTH = { id: 'group-1', name: 'North' };
const PASSING: ReadonlyArray<DriveReaderError> = [
  { kind: 'auth', message: 'sign in again' },
  { kind: 'throttled', message: 'too many requests' },
  { kind: 'transient', message: 'the service is busy' },
];
const reader = createDriveReaderFake({ sites: [SITE], drives: [{ id: 'drive-1', name: 'Documents' }] });

// A list of sites that came, and names each refusal of one of its parts.
const sitesWithout = (...refusals: ReadonlyArray<DriveReaderError>): RunSyncDeps['reader'] => ({
  ...reader,
  listSites: async (refused) => {
    refusals.forEach((error) => refused?.(LISTED, error));
    return ok([SITE]);
  },
});
const notebooksWithout = (...refusals: ReadonlyArray<DriveReaderError>): Partial<RunSyncDeps> => ({
  notebooks: {
    listNotebooks: async (_sites, refused) => {
      refusals.forEach((error) => refused?.(NORTH, error));
      return ok([]);
    },
  },
});

describe('a source named by the person that is on no list', () => {
  it.each([...PASSING])('is not called unknown while a refusal can pass: %p', async (error) => {
    const { result: notebook } = await runWith({ notebookId: 'Notes' }, { deps: notebooksWithout(DENIED, error) });
    const { result: lists } = await runWith({ listsSite: 'Archive' }, { deps: { reader: sitesWithout(DENIED, error) } });
    const { result: plan } = await runWith({ planId: 'Budget' }, { deps: { groups: { listGroups: async () => err(error) } } });

    expect(notebook).toMatchObject({ ok: false, error: { step: 'listNotebooks', cause: error.kind, message: error.message } });
    expect(lists).toMatchObject({ ok: false, error: { step: 'listSites', cause: error.kind, message: error.message } });
    expect(plan).toMatchObject({ ok: false, error: { step: 'findPlan', cause: error.kind, message: error.message } });
  });

  it('carries the status of the refusal that gave one, and none when none did', async () => {
    const [step, message] = ['findNotebook', 'no notebook you can read is Notes'];
    const { result: refused } = await runWith({ notebookId: 'Notes' }, { deps: notebooksWithout(LOCKED, DENIED) });
    const { result: unknown } = await runWith({ notebookId: 'Notes' });

    expect(refused).toStrictEqual(err({ step, cause: 'bad-choice', message, status: 403, ran: [] }));
    expect(unknown).toStrictEqual(err({ step, cause: 'bad-choice', message, ran: [] }));
  });

  it('is looked for among the plans without the groups, and the log says why', async () => {
    const asked: Array<ReadonlyArray<unknown>> = [];
    const plans: RunSyncDeps['plans'] = {
      listPlans: async (groups) => {
        asked.push(groups);
        return ok([{ id: 'plan-1', title: 'Budget', groupId: '' }]);
      },
      plan: async () => err(MISSING),
    };
    const { synced, logger } = await runWith({ planId: 'Budget' }, { deps: { plans, groups: { listGroups: async () => err(DENIED) } } });

    expect([asked, synced]).toEqual([[[]], ['plan Budget']]);
    expect(logger.calls.filter(({ level }) => level === 'warn')).toEqual([{ level: 'warn', event: 'groups.unlisted', meta: { cause: 'permanent' } }]);
  });
});

describe('what is kept of a source that is named and refused', () => {
  const refusing = (error: DriveReaderError): Partial<RunSyncDeps> => ({
    reader: { ...reader, siteById: async () => err(error), siteByUrl: async () => err(error), listSites: async () => err(error) },
    groups: { listGroups: async () => err(error) },
    todo: { taskLists: async () => err(error) },
    teams: { listTeams: async () => err(error), listChannels: async () => err(error) },
  });

  it.each<[Partial<RunSyncInput>, string, string, Readonly<Record<string, unknown>>]>([
    [{ siteId: 'site-1' }, 'site', 'site-1', { siteId: 'site-1' }],
    [{ siteUrl: SITE.webUrl, driveIds: ['drive-1'] }, 'site', SITE.webUrl, { siteUrl: SITE.webUrl, driveIds: ['drive-1'] }],
    [{ groupId: 'group-1' }, 'group', 'group-1', { groupId: 'group-1' }],
    [{ todoListId: 'Tasks' }, 'todo', 'Tasks', { todoListId: 'Tasks' }],
    [{ teamId: 'Sales' }, 'team', 'Sales', { teamId: 'Sales' }],
    [{ onedrive: true }, 'site', 'your OneDrive', { onedrive: true }],
  ])('is the wish of %p', async (input, kind, name, ask) => {
    const { held } = await runWith(input, { deps: refusing(DENIED) });

    expect(held.asked.map((one) => ({ kind: one.kind, name: one.name, ask: one.ask }))).toStrictEqual([{ kind, name, ask } as never]);
  });

  it.each([{ siteId: 'site-1' }, { siteUrl: SITE.webUrl }])('is nothing for a site that is not there: %p', async (input) => {
    const { held, result } = await runWith(input, { deps: refusing(MISSING) });

    expect([held.asked, result.ok]).toEqual([[], false]);
  });

  it('is said when the file cannot be put back as it was', async () => {
    const full = { step: 'saveChosen', cause: 'locked', message: 'the file is open' };
    const { result } = await runWith({ siteId: 'site-1' }, { deps: refusing(MISSING), save: (count) => (count === 2 ? err(full) : ok(undefined)) });

    expect(result).toMatchObject({ ok: false, error: full });
  });
});

describe('the question which libraries to take', () => {
  it.each<[string, Partial<RunSyncInput>, number]>([
    ['is asked for a site named by its id', { siteId: SITE.id }, 1],
    ['is asked for a site named by its address', { siteUrl: SITE.webUrl }, 1],
    ['is not asked when another source is named with it', { siteId: SITE.id, mailbox: true }, 0],
    ['is not asked for a team', { teamId: 'Sales' }, 0],
  ])('%s', async (_what, input, times) => {
    const questions: string[] = [];
    const prompt = {
      show: () => undefined,
      ask: async (question: string) => {
        questions.push(question);
        return '1';
      },
    };
    const teams = { listTeams: async () => ok([{ id: 'team-1', name: 'Sales' }]), listChannels: async () => ok([{ id: 'channel-1', name: 'General' }]) };
    await runWith(input, { deps: { prompt, teams } });

    expect(questions).toEqual(Array.from({ length: times }, () => 'Libraries:'));
  });
});

describe('a stored list of the sites', () => {
  const stored = (short?: ReadonlyArray<typeof LISTED>): Partial<RunSyncDeps> => ({
    reader: createDriveReaderFake({ sites: [{ ...SITE, name: 'Fresh' }], drives: [{ id: 'drive-1', name: 'Documents' }] }),
    cachedSites: async () => ({ listedAt: TODAY, sites: [{ ...SITE, name: 'Stored' }], ...(short === undefined ? {} : { short }) }),
  });

  it.each([
    ['whole', [], 'Stored'],
    ['known to lack a part', [LISTED], 'Fresh'],
    ['of an older version, which did not know', undefined, 'Fresh'],
  ])('that is %s answers for every site with the one that is %s', async (_what, short, name) => {
    expect((await runWith({ every: ['site'] }, { deps: stored(short) })).synced).toEqual([`site ${name}`]);
  });

  it.each([
    ['whole', [], 'Stored'],
    ['known to lack a part', [LISTED], 'Fresh'],
    ['of an older version, which did not know', undefined, 'Stored'],
  ])('that is %s answers for a site named for its lists', async (_what, short, name) => {
    expect((await runWith({ listsSite: SITE.id }, { deps: stored(short) })).synced).toEqual([`lists ${name}`]);
  });

  it('that lacks a part is drawn with a word on it, and every kind found through it is still owed', async () => {
    const { shown, held } = await runWith({}, { deps: stored([LISTED]), answers: ['all'] });

    expect(shown).toContain('refused lists: site, site, lists, notebook');
    expect(held.asked.map(({ name, of }) => [name, of])).toEqual(
      ['every site', 'every Loop workspace', 'the lists of every site', 'every notebook'].map((name) => [name, [LISTED]])
    );
  });

  it('is renewed while the run works, with the parts that are missing now and no others', async () => {
    const kept: Array<ReadonlyArray<unknown>> = [];
    const rememberSites: RunSyncDeps['rememberSites'] = async (_sites, short) => {
      kept.push(short);
    };
    await runWith({}, { deps: { ...stored([]), rememberSites }, answers: ['m'] });
    await runWith({}, { deps: { ...stored([]), reader: sitesWithout(DENIED), rememberSites }, answers: ['m'] });

    expect(kept).toEqual([[], [LISTED]]);
  });
});

describe('the picker', () => {
  const refusals: ReadonlyArray<readonly [string, Partial<RunSyncDeps>]> = [
    ['group, plan', { groups: { listGroups: async () => err(DENIED) } }],
    ['todo', { todo: { taskLists: async () => err(DENIED) } }],
    ['team', { teams: { listTeams: async () => err(DENIED), listChannels: async () => ok([]) } }],
    ['notebook', { notebooks: { listNotebooks: async () => err(DENIED) } }],
    ['plan', { plans: { listPlans: async () => err(DENIED), plan: async () => err(DENIED) } }],
  ];

  it.each([...refusals])('says that the list of %s is refused', async (kinds, deps) => {
    const { shown } = await runWith({}, { deps, answers: ['q'] });

    expect(shown.filter((line) => line.startsWith('refused lists'))).toEqual([`refused lists: ${kinds}`]);
  });

  it('says nothing of refused lists when each one came', async () => {
    const { shown } = await runWith({}, { answers: ['q'] });

    expect(shown.filter((line) => line.startsWith('refused lists'))).toStrictEqual([]);
  });

  it('left without a choice says nothing of what an earlier run still owes', async () => {
    const mailbox = { kind: 'mailbox' as const, id: 'me', name: 'Mailbox', since: TODAY };
    const { shown, result } = await runWith({}, { chosen: { sources: [mailbox] }, answers: ['q'] });

    expect(result).toEqual(ok([]));
    expect(shown.filter((line) => line.includes('not complete'))).toStrictEqual([]);
  });

  it('writes down that the channels of the one team chosen are still to be said', async () => {
    const teams = { listTeams: async () => ok([{ id: 'team-1', name: 'Sales' }]), listChannels: async () => err(DENIED) };
    const { held } = await runWith({}, { deps: { teams, reader: createDriveReaderFake({ sites: [] }) }, answers: ['1'] });

    expect(held.sources).toMatchObject([{ kind: 'team', name: 'Sales', open: true }]);
  });
});

describe('the people directory in an update that names it', () => {
  const held = (kind: 'people' | 'mailbox', name: string): Partial<RunSyncDeps> => ({
    listSyncedSources: async () => ok([{ kind, id: kind === 'people' ? 'people' : 'me', name, lastRun: TODAY, fileCount: 1 }]),
    view: { ...VIEW, peopleNotTaken: (why) => `people not taken: ${why}` },
  });

  it('is said to be missing when the copy holds other sources only', async () => {
    const { shown } = await runWith({ command: 'update', people: true }, { deps: held('mailbox', 'Mailbox') });

    expect(shown).toContain('people not taken: none-yet');
  });

  it('is copied without a word when the copy holds it', async () => {
    const { shown, synced } = await runWith({ command: 'update', people: true }, { deps: held('people', 'People') });

    expect(shown).not.toContain('people not taken: none-yet');
    expect(synced).toEqual(['people People']);
  });
});
