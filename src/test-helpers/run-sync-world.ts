import type { Chosen } from '../domain/chosen-sources.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { SourceKind } from '../domain/sync-state.ts';
import { pickerView } from '../composition/picker-view.ts';
import type { StepError } from '../use-cases/ports/step-error.ts';
import { createRunSync } from '../use-cases/run-sync.ts';
import type { RunSyncDeps, RunSyncInput } from '../use-cases/run-sync.ts';
import type { SourceRun } from '../use-cases/sync-site.ts';
import { createDriveReaderFake } from './drive-reader-fake.ts';
import { createLoggerFake } from './logger-fake.ts';
import type { LoggerFake } from './logger-fake.ts';
import { createPromptFake } from './prompt-fake.ts';

// One run of the use-case alone, with a file of what was chosen, where each test says only what differs.
export const TODAY = '2026-10-14';
export const SITE = { id: 'site-1', name: 'Projects', webUrl: 'https://tenant.example/sites/projects' };
export const LISTED = { id: 'sites:/me/joinedTeams', name: 'sites of your teams' };

export type Ran = {
  readonly result: Awaited<ReturnType<ReturnType<typeof createRunSync>>>;
  readonly runs: ReadonlyArray<SourceRun>;
  readonly shown: ReadonlyArray<string>;
  // The sources that were copied, by kind and name, in their order.
  readonly synced: ReadonlyArray<string>;
  readonly saves: ReadonlyArray<Chosen>;
  readonly held: Chosen;
  readonly logger: LoggerFake;
};

type Setting = {
  readonly deps?: Partial<RunSyncDeps>;
  readonly chosen?: Partial<Chosen>;
  readonly answers?: ReadonlyArray<string>;
  // What the save with this number answers, counted from one.
  readonly save?: (count: number) => Result<void, StepError>;
};

const SUMMARY = { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

export const runWith = async (input: Partial<RunSyncInput>, { deps = {}, chosen = {}, answers = [], save = () => ok(undefined) }: Setting = {}): Promise<Ran> => {
  const synced: string[] = [];
  const saves: Chosen[] = [];
  let held: Chosen = { sources: [], asked: [], ...chosen };
  const prompt = createPromptFake(answers);
  const logger = createLoggerFake();
  const copied = async (kind: SourceKind, source: string, id: string): Promise<Result<SourceRun, StepError>> => {
    synced.push(`${kind} ${source}`);
    return ok({ id: `${kind}!${id}`, kind, source, summary: SUMMARY, notes: { skipped: [], failed: [], givenUp: [], archived: [] } });
  };
  const runSync = createRunSync({
    reader: createDriveReaderFake({ sites: [SITE], drives: [{ id: 'drive-1', name: 'Documents' }] }),
    prompt,
    logger,
    view: { ...pickerView, listsRefused: (kinds) => `refused lists: ${kinds.join(', ')}` },
    chosen: {
      load: async () => ok(held),
      save: async (now) => {
        saves.push(now);
        const saved = save(saves.length);
        if (saved.ok) held = now;
        return saved;
      },
    },
    groups: { listGroups: async () => ok([]) },
    todo: { taskLists: async () => ok([]) },
    teams: { listTeams: async () => ok([]), listChannels: async () => ok([{ id: 'channel-1', name: 'General' }]) },
    notebooks: { listNotebooks: async () => ok([]) },
    plans: { listPlans: async () => ok([]), plan: async () => err({ kind: 'permanent', status: 404, message: 'no such plan' }) },
    listSyncedSources: async () => ok([]),
    savedDrives: async () => [],
    savedChannels: async () => [],
    savedNotebook: async () => undefined,
    savedPlan: async () => undefined,
    cachedSites: async () => undefined,
    rememberSites: async () => undefined,
    storedSince: async () => ok('all'),
    rememberSince: async () => undefined,
    today: () => TODAY,
    writeGlobalReport: async () => undefined,
    syncSite: async ({ site }) => copied('site', site.name, site.id),
    syncGroup: async ({ group }) => copied('group', group.name, group.id),
    syncTodo: async ({ list }) => copied('todo', list.name, list.id),
    syncTeam: async ({ team }) => copied('team', team.name, team.id),
    syncNotebook: async ({ notebook }) => copied('notebook', notebook.name, notebook.id),
    syncLists: async ({ site }) => copied('lists', site.name, site.id),
    syncPlan: async ({ plan }) => copied('plan', plan.title, plan.id),
    syncMailbox: async () => copied('mailbox', 'Mailbox', 'me'),
    syncCalendar: async () => copied('calendar', 'Calendar', 'calendar'),
    syncPeople: async () => copied('people', 'People', 'people'),
    syncChats: async () => copied('chats', 'Chats', 'chats'),
    ...deps,
  });
  const result = await runSync({ command: 'sync', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false, since: 'all', ...input });
  return { result, runs: result.ok ? result.value : (result.error.ran ?? []), shown: prompt.shown, synced, saves, held, logger };
};
