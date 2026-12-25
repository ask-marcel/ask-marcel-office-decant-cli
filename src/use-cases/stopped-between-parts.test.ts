import { describe, expect, it } from 'bun:test';
import { UNREAD } from '../domain/retry-ledger.ts';
import type { RunningProblems } from '../domain/problem-row.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import type { RecordProblems } from './ports/record-problems.ts';
import type { TeamReaderError } from './ports/team-reader.ts';
import { createConvertFile } from './convert-file.ts';
import { createSyncMailbox } from './sync-mailbox.ts';
import { createSyncSite } from './sync-site.ts';
import { createSyncTeam } from './sync-team.ts';

const DENIED = { kind: 'permanent', status: 403, message: 'accessDenied' } as const;
type Refusal = TeamReaderError;
const FULL = { step: 'recordProblems', cause: 'write-failed', message: 'ENOSPC' };
const PLAIN = { dryRun: false, concurrency: 1 } as const;

const shared = (): { files: ReturnType<typeof createFilesFake>; clock: ReturnType<typeof createClockFake>; logger: ReturnType<typeof createLoggerFake> } => ({
  files: createFilesFake(),
  clock: createClockFake('2026-09-09T14:00:00Z'),
  logger: createLoggerFake(),
});

const recorder = (): { readonly given: RunningProblems[]; readonly recordProblems: RecordProblems } => {
  const given: RunningProblems[] = [];
  return {
    given,
    recordProblems: async (problems) => {
      given.push(problems);
      return ok(undefined);
    },
  };
};

describe('a team whose second channel stops the run', () => {
  const team = { id: 'team-1', name: 'Northwind' };
  const channels = [
    { id: 'a', name: 'Sales' },
    { id: 'b', name: 'Travel' },
  ];
  const syncTeam = (asked: string[], refused: Refusal = DENIED): ReturnType<typeof createSyncTeam> => {
    const postsDelta = async (_team: string, channel: string): Promise<Result<never, Refusal>> => {
      asked.push(channel);
      return err(channel === 'a' ? refused : { kind: 'auth', message: 'the sign-in ended' });
    };
    return createSyncTeam({ ...shared(), progress: createProgressFake(), kbRoot: 'kb', timezone: 'UTC', reader: { ...createTeamReaderFake(), postsDelta } });
  };

  it.each([
    ['has no access', 'skipped', DENIED],
    ['was not listed', 'failed', { kind: 'permanent', status: 400, message: 'not supported' }],
  ] as const)('has recorded that the first one %s, to be told at the end', async (_what, list, refused) => {
    const { given, recordProblems } = recorder();
    const done = await syncTeam([], refused)({ ...PLAIN, team, channels, recordProblems });
    const last = given.at(-1);

    expect(done).toMatchObject({ ok: false, error: { cause: 'auth' } });
    expect(last?.notes[list].map(({ path }) => path)).toEqual(['Sales']);
    expect(last?.later).toEqual(last?.notes[list]);
  });

  it('is not asked for the second one when the first cannot be recorded', async () => {
    const asked: string[] = [];
    const done = await syncTeam(asked)({ ...PLAIN, team, channels, recordProblems: async () => err(FULL) });

    expect(done).toEqual(err(FULL));
    expect(asked).toEqual(['a']);
  });
});

describe('a mailbox with a folder that Microsoft refused', () => {
  const folder = (id: string, name: string): { id: string; name: string; childCount: number; itemCount: number } => ({ id, name, childCount: 0, itemCount: 1 });
  const message = {
    ...{ id: 'm1', conversationId: 'c1', subject: 'Offsite', received: '2026-09-08T10:00:00Z', hasAttachments: false, to: [], isDeleted: false, folderId: 'inbox' },
    ...{ from: { name: 'Jane Doe', address: 'jane@example.com' } },
  };
  const syncMailbox = (rendered: () => void): ReturnType<typeof createSyncMailbox> => {
    const fake = createMailReaderFake({
      folders: [folder('plans', 'Plans'), folder('inbox', 'Inbox')],
      pages: [{ messages: [message], skipped: 0, deltaLink: 'cursor' }],
    });
    const folderDelta: typeof fake.folderDelta = async (...given) => (given[0] === 'plans' ? err(DENIED) : fake.folderDelta(...given));
    const renderThread = async (): Promise<ReturnType<typeof err<{ readonly kind: 'transient'; readonly message: string }>>> => {
      rendered();
      return err({ kind: 'transient', message: 'Graph is busy' });
    };
    return createSyncMailbox({ ...shared(), progress: createProgressFake(), kbRoot: 'kb', timezone: 'UTC', reader: { ...fake, folderDelta }, renderThread });
  };

  it('has recorded the folder before the first thread, since the queue is saved by then', async () => {
    const { given, recordProblems } = recorder();
    let before: ReadonlyArray<string> | undefined;
    await syncMailbox(() => (before ??= given.flatMap(({ notes }) => notes.failed.map(({ path }) => path))))({ ...PLAIN, maxBytes: 1024, recordProblems });

    expect(before?.join()).toContain('Plans');
  });

  it('writes no thread when the folder cannot be recorded', async () => {
    let threads = 0;
    const done = await syncMailbox(() => (threads += 1))({ ...PLAIN, maxBytes: 1024, recordProblems: async () => err(FULL) });

    expect([done, threads]).toEqual([err(FULL), 0]);
  });
});

describe('a site with a document that Microsoft refused by its id', () => {
  const site = { id: 's1', name: 'Papers', webUrl: 'https://contoso.sharepoint.com/sites/papers' };
  const drives = [
    { id: 'd1', name: 'Documents' },
    { id: 'd2', name: 'Plans' },
  ];
  const STATE = 'kb/SharePoint sites/Papers/.sync-state.json';
  const held = (name: string, more: object = {}): object => ({ name, deltaLink: name, pending: [], items: {}, retry: {}, folders: {}, ...more });
  const known = {
    items: { i1: { path: 'Moved.txt', cTag: 'v1', outputs: ['kb/SharePoint sites/Papers/Documents/Moved.txt.md'] } },
    unplaced: { i1: { attempts: 1, version: UNREAD, name: 'Moved.txt', reason: 'permanent: accessDenied', asked: '2026-09-08' } },
  };
  const syncSite = async (
    recordProblems: RecordProblems,
    failCursors: Readonly<Record<string, typeof DENIED>> = {}
  ): Promise<{ readonly done: unknown; readonly saved: string; readonly before: string }> => {
    const before = JSON.stringify({ version: 1, source: { kind: 'site', ...site }, lastRun: '', drives: { d1: held('Documents', known), d2: held('Plans') } });
    const deps = {
      ...shared(),
      files: createFilesFake({ texts: { [STATE]: before } }),
      progress: createProgressFake(),
      kbRoot: 'kb',
      timezone: 'UTC',
      reader: createDriveReaderFake({ failItemReads: { i1: DENIED }, failCursors }),
    };
    const done = await createSyncSite({ ...deps, convertFile: createConvertFile(deps) })({ ...PLAIN, site, drives, maxBytes: 1024, recordProblems });
    return { done, saved: deps.files.written.get(STATE) ?? '', before };
  };

  it('has recorded it before the first save, also when a later run asks again', async () => {
    const { given, recordProblems } = recorder();
    await syncSite(recordProblems);

    expect(given[0]?.notes.failed).toEqual([{ path: 'Moved.txt', reason: 'permanent: accessDenied' }]);
  });

  it('saves nothing when it cannot be recorded', async () => {
    const { done, saved, before } = await syncSite(async () => err(FULL));

    expect(done).toEqual(err(FULL));
    expect(saved).toBe(before);
  });

  it('stops after a library whose own notes cannot be recorded, before the next one', async () => {
    let asked = 0;
    const { done } = await syncSite(async () => ((asked += 1) === 2 ? err(FULL) : ok(undefined)));

    expect([done, asked]).toEqual([err(FULL), 2]);
  });

  it('records a library that was not listed as one to be told at the end', async () => {
    const { given, recordProblems } = recorder();
    await syncSite(recordProblems, { Documents: DENIED });

    expect(given[0]?.notes.failed.map(({ path }) => path)).toEqual(['Documents']);
    expect(given[0]?.later).toEqual(given[0]?.notes.failed);
  });
});
