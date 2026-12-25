import { describe, expect, it } from 'bun:test';
import type { Asked } from '../domain/chosen-sources.ts';
import { err, ok } from '../domain/result.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { LISTED, SITE, TODAY, runWith } from '../test-helpers/run-sync-world.ts';
import type { DriveReaderError } from './ports/drive-reader.ts';
import type { RunSyncDeps } from './run-sync.ts';

const BUSY: DriveReaderError = { kind: 'transient', message: 'the service is busy' };
const DENIED: DriveReaderError = { kind: 'permanent', status: 403, message: 'access denied' };
const SIGNED_OUT: DriveReaderError = { kind: 'auth', message: 'sign in again' };
const TEAMS: Asked = { kind: 'team', name: 'every team', since: TODAY, ask: { every: ['team'] } };
const SITES: Asked = { kind: 'site', name: 'every site', since: TODAY, ask: { every: ['site'] } };
const MAILBOX = { kind: 'mailbox' as const, id: 'me', name: 'Mailbox', since: TODAY };
const HELD: SyncedSource = { kind: 'todo', id: 'list-1', name: 'Tasks', lastRun: '2026-10-13', fileCount: 1 };
const teamsFail = (error: DriveReaderError): RunSyncDeps['teams'] => ({ listTeams: async () => err(error), listChannels: async () => ok([]) });
// A list of sites that came, but without one of its parts.
const lacking = (error: DriveReaderError): RunSyncDeps['reader'] => ({
  ...createDriveReaderFake(),
  listSites: async (refused) => {
    refused?.(LISTED, error);
    return ok([SITE]);
  },
});

describe('an update that asks again for a list that was refused', () => {
  it('says on the screen that the list is refused again, and copies the other sources', async () => {
    const { result, shown, synced, held } = await runWith({ command: 'update' }, { chosen: { asked: [TEAMS], sources: [MAILBOX] }, deps: { teams: teamsFail(BUSY) } });

    expect(result.ok).toBe(true);
    expect(shown.filter((line) => line.includes('every team') && line.includes('listTeams'))).toHaveLength(1);
    expect(synced).toEqual(['mailbox Mailbox']);
    expect(held.asked.map(({ name }) => name)).toEqual(['every team']);
  });

  it('stops at a sign-in that ended, before any source is read', async () => {
    const { result, synced } = await runWith({ command: 'update' }, { chosen: { asked: [TEAMS], sources: [MAILBOX] }, deps: { teams: teamsFail(SIGNED_OUT) } });

    expect(result).toMatchObject({ ok: false, error: { step: 'listTeams', cause: 'auth' } });
    expect(synced).toStrictEqual([]);
  });

  it('stops when what it found cannot be written down', async () => {
    const locked = { step: 'saveChosen', cause: 'locked', message: 'the file is open' };
    const { result, synced } = await runWith({ command: 'update' }, { chosen: { asked: [TEAMS], sources: [MAILBOX] }, save: () => err(locked) });

    expect(result).toMatchObject({ ok: false, error: locked });
    expect(synced).toStrictEqual([]);
  });

  it('says which entry nobody can answer, and lets it go', async () => {
    const strange: Asked = { kind: 'team', name: 'an old wish', since: TODAY, ask: { unknown: 'x' } };
    const { shown, runs, held } = await runWith({ command: 'update' }, { chosen: { asked: [strange] } });

    expect(shown.join('\n')).toContain('nothing is asked for by an old wish');
    expect(runs[0]?.notes.failed[0]?.reason).toBe('failed at readChosen: nothing is asked for by an old wish');
    expect(held.asked).toStrictEqual([]);
  });

  it('takes the To Do lists all the same while another list is still owed', async () => {
    const todo = { taskLists: async () => ok([{ id: 'list-2', name: 'Shopping' }]) };
    const allTodoLists = { kept: async () => true, keep: async () => undefined };
    const { synced } = await runWith({ command: 'update' }, { chosen: { asked: [TEAMS] }, deps: { teams: teamsFail(BUSY), todo, allTodoLists } });

    expect(synced).toEqual(['todo Shopping']);
  });

  it.each([
    ['the stored list, when only the sites themselves are owed', SITES, false, 0],
    ['Microsoft, when the list lacked a part of its own', { ...SITES, of: [{ id: 'group-1', name: 'North' }, LISTED] }, false, 1],
    ['the stored list, when what it lacked is no part of the list', { ...SITES, of: [{ id: 'group-1', name: 'North' }] }, false, 0],
    ['Microsoft, when the person asks for a new list', SITES, true, 1],
  ])('reads the sites from %s', async (_from, asked, refresh, times) => {
    const reader = createDriveReaderFake({ sites: [SITE], drives: [{ id: 'drive-1', name: 'Documents' }] });
    const cachedSites = async (): ReturnType<RunSyncDeps['cachedSites']> => ({ listedAt: TODAY, sites: [SITE], short: [] });
    await runWith({ command: 'update', refresh }, { chosen: { asked: [asked] }, deps: { reader, cachedSites } });

    expect(reader.calls.filter((call) => call === 'listSites')).toHaveLength(times);
  });

  it('names the list of To Do lists that is refused by its kind and an id of its own', async () => {
    const deps = { todo: { taskLists: async () => err(BUSY) }, allTodoLists: { kept: async () => true, keep: async () => undefined }, listSyncedSources: async () => ok([HELD]) };
    const { runs, synced } = await runWith({ command: 'update' }, { deps });

    expect(synced).toEqual(['todo Tasks']);
    expect(runs.filter((run) => run.summary.failed === 1).map(({ id, kind }) => [id, kind])).toEqual([['todo-lists', 'todo']]);
  });

  it('follows the chat that was named when the chats are in the copy already', async () => {
    const followed: Array<string | undefined> = [];
    const syncChats: RunSyncDeps['syncChats'] = async ({ chat }) => {
      followed.push(chat);
      return err({ step: 'listChats', cause: 'transient', message: 'busy' });
    };
    const chats = { kind: 'chats' as const, id: 'chats', name: 'Chats' };
    const listSyncedSources: RunSyncDeps['listSyncedSources'] = async () => ok([{ ...chats, lastRun: TODAY, fileCount: 1 }]);
    await runWith({ command: 'update' }, { chosen: { sources: [{ ...chats, since: TODAY, follow: { chat: 'Lunch' } }] }, deps: { syncChats, listSyncedSources } });

    expect(followed).toEqual(['Lunch']);
  });
});

describe('a kind taken whole', () => {
  it.each(['site', 'notebook', 'lists'] as const)('stops at a sign-in that ended while the sites were listed, for %s', async (kind) => {
    const { result, synced } = await runWith({ every: [kind] }, { deps: { reader: lacking(SIGNED_OUT) } });

    expect(result).toMatchObject({ ok: false, error: { cause: 'auth', message: 'sign in again' } });
    expect(synced).toStrictEqual([]);
  });

  it.each<[NonNullable<Parameters<typeof runWith>[0]['every']>[number], string, Partial<RunSyncDeps>]>([
    ['notebook', 'listNotebooks', { notebooks: { listNotebooks: async () => err(DENIED) } }],
    ['plan', 'listGroups', { groups: { listGroups: async () => err(DENIED) } }],
    ['plan', 'listPlans', { plans: { listPlans: async () => err(DENIED), plan: async () => err(DENIED) } }],
    ['site', 'listSites', { reader: createDriveReaderFake({ failWith: DENIED }) }],
    ['notebook', 'listSites', { reader: createDriveReaderFake({ failWith: DENIED }) }],
  ])('says that %s failed at %s, with the status', async (kind, step, deps) => {
    const { result } = await runWith({ every: [kind] }, { deps });

    expect(result).toMatchObject({ ok: false, error: { step, cause: 'permanent', message: 'access denied', status: 403 } });
  });

  it('says a refused list before the sources that can be copied', async () => {
    const { shown, synced } = await runWith({ every: ['team', 'site'] }, { deps: { teams: teamsFail(BUSY) } });

    expect(synced).toEqual(['site Projects']);
    expect(shown[0]).toEndWith(': failed at listTeams: the service is busy');
  });

  it('stops when the answer of a list cannot be written down', async () => {
    const locked = { step: 'saveChosen', cause: 'locked', message: 'the file is open' };
    const { result, synced } = await runWith({ every: ['site'] }, { save: (count) => (count === 2 ? err(locked) : ok(undefined)) });

    expect(result).toMatchObject({ ok: false, error: locked });
    expect(synced).toStrictEqual([]);
  });
});
