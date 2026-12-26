import { tmpdir } from 'node:os';
import { commands, createLocalFileReader, createReadClient } from '@ask-marcel/office-read';
import { commands as writeCommands, createWriteClient } from '@ask-marcel/office-write';
import type { SiteRef } from '../domain/site-state.ts';
import { createSystemClock } from '../infra/clock-system.ts';
import type { ConvertBytes, MarcelApi, MarcelCommand } from '../infra/drive-reader-marcel.ts';
import { createDriveReaderFromApi, createMarcelCall } from '../infra/drive-reader-marcel.ts';
import { withPdfRenders } from './pdf-renders.ts';
import { MAILBOX_NAME } from '../domain/mail-state.ts';
import { createGroupReaderFromCall } from '../infra/group-reader-marcel.ts';
import type { GroupReader } from '../use-cases/ports/group-reader.ts';
import { createTodoReaderFromCall } from '../infra/todo-reader-marcel.ts';
import type { TodoReader } from '../use-cases/ports/todo-reader.ts';
import { createTeamReaderFromCall } from '../infra/team-reader-marcel.ts';
import { createPeopleReaderFromCall } from '../infra/people-reader-marcel.ts';
import type { PeopleReader } from '../use-cases/ports/people-reader.ts';
import { createSyncPeople } from '../use-cases/sync-people.ts';
import { createCalendarReaderFromCall } from '../infra/calendar-reader-marcel.ts';
import { createChatReaderFromCall } from '../infra/chat-reader-marcel.ts';
import type { ChatReader } from '../use-cases/ports/chat-reader.ts';
import { createBringPictures, syncAfter } from '../use-cases/bring-pictures.ts';
import type { SourceRun } from '../use-cases/sync-site.ts';
import type { RunFiles } from '../use-cases/record-rows.ts';
import { createMendSources, createSyncMended } from '../use-cases/mend-sources.ts';
import { CHATS_STATE_FILE, chatsRoot, createSyncChats } from '../use-cases/sync-chats.ts';
import type { CalendarReader } from '../use-cases/ports/calendar-reader.ts';
import { createSyncCalendar } from '../use-cases/sync-calendar.ts';
import { createNotebookReaderFromCall } from '../infra/notebook-reader-marcel.ts';
import type { NotebookReader } from '../use-cases/ports/notebook-reader.ts';
import { createSyncNotebook } from '../use-cases/sync-notebook.ts';
import { createListReaderFromCall } from '../infra/list-reader-marcel.ts';
import type { ListReader } from '../use-cases/ports/list-reader.ts';
import { createSyncLists } from '../use-cases/sync-lists.ts';
import { createPlanReaderFromCall } from '../infra/plan-reader-marcel.ts';
import type { PlanReader } from '../use-cases/ports/plan-reader.ts';
import { createSyncPlan } from '../use-cases/sync-plan.ts';
import { parsePlanState } from '../domain/plan-state.ts';
import type { Plan } from '../domain/planner.ts';
import { parseNotebookState } from '../domain/notebook-state.ts';
import type { Notebook } from '../domain/onenote.ts';
import type { ChannelSummary, TeamReader, TeamSummary } from '../use-cases/ports/team-reader.ts';
import { createMailReaderFromCall } from '../infra/mail-reader-marcel.ts';
import type { ChildConversion } from '../infra/convert-in-child.ts';
import { createBunSpawn, createChildConversion } from '../infra/convert-in-child.ts';
import { createDisk } from '../infra/disk.ts';
import { createHtmlToMarkdown } from '../infra/html-to-markdown.ts';
import { createBunLocalFiles, createDiskFileReader } from '../infra/local-file-reader.ts';
import { createWinstonLogger } from '../infra/logger.ts';
import { createPruneDisk } from '../infra/prune-disk.ts';
import { renderPruneLine, renderPruneOwnWords, renderPruneSource, renderPruneTotal } from '../presenter/render-prune.ts';
import { archiveKeptFrom, createPrune } from '../use-cases/prune.ts';
import { createRunPrune } from '../use-cases/run-prune.ts';
import type { RunPrune } from '../use-cases/run-prune.ts';
import type { PruneDisk } from '../use-cases/ports/prune-disk.ts';
import type { PruneView } from '../use-cases/ports/prune-view.ts';
import { withPruneKeysOf } from '../domain/prune-settings.ts';
import { createSourceWaits } from '../infra/source-waits.ts';
import type { SourceWaits } from '../infra/source-waits.ts';
import { withoutWaits } from '../infra/without-waits.ts';
import { createStderrProgress, createStderrStatus, withCount } from '../infra/progress-bar.ts';
import type { RunProgress } from '../infra/progress-bar.ts';
import { createStdinPrompt } from '../infra/prompt-stdin.ts';
import { createConvertAttachment } from '../use-cases/convert-attachment.ts';
import { createConvertFile } from '../use-cases/convert-file.ts';
import { createLastTries } from '../use-cases/last-tries.ts';
import { createListSyncedSources } from '../use-cases/list-synced-sources.ts';
import type { Clock } from '../use-cases/ports/clock.ts';
import type { DriveReader, SiteSummary } from '../use-cases/ports/drive-reader.ts';
import type { MailReader } from '../use-cases/ports/mail-reader.ts';
import type { AppendText, Files, RemoveFile, RemoveFolder } from '../use-cases/ports/files.ts';
import type { Logger } from '../use-cases/ports/logger.ts';
import type { Progress } from '../use-cases/ports/progress.ts';
import type { Prompt } from '../use-cases/ports/prompt.ts';
import type { SiteListPart, ToldLeftOut } from '../domain/site-list-part.ts';
import { createChosenStore } from '../use-cases/chosen-store.ts';
import { createRunSync } from '../use-cases/run-sync.ts';
import { createUpdateWhenStale, withUnwrittenPages } from '../use-cases/update-when-stale.ts';
import { createOpenChangeLog } from '../use-cases/change-log.ts';
import { createWriteProblemFile } from '../use-cases/problem-file.ts';
import { createOpenProblemLog } from '../use-cases/problem-log.ts';
import { createGetFile } from '../use-cases/get-file.ts';
import { createGetLocal } from '../use-cases/get-local.ts';
import { PICKED_MAILBOX, createGetMail } from '../use-cases/get-mail.ts';
import { createGetOne } from '../use-cases/get-one.ts';
import type { GetOne } from '../use-cases/get-one.ts';
import type { UpdateWhenStale } from '../use-cases/update-when-stale.ts';
import type { RunSync } from '../use-cases/run-sync.ts';
import { createRenderThread } from '../use-cases/render-thread.ts';
import { GROUP_STATE_FILE, createSyncGroup, groupRoot } from '../use-cases/sync-group.ts';
import { createSyncTodo } from '../use-cases/sync-todo.ts';
import { createSyncTeam } from '../use-cases/sync-team.ts';
import { parseTeamState } from '../domain/team-state.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { createSyncMailbox, mailStatePath } from '../use-cases/sync-mailbox.ts';
import { createWriteGlobalReport } from '../use-cases/write-global-report.ts';
import type { WriteGlobalReport } from '../use-cases/write-global-report.ts';
import { createSourceSeconds } from '../use-cases/source-seconds.ts';
import { createSyncSite, resolveSite } from '../use-cases/sync-site.ts';
import type { SiteCache } from '../domain/site-cache.ts';
import { parseSiteCache, serializeSiteCache } from '../domain/site-cache.ts';
import {
  REACH_SHAPE,
  SETTINGS_FILE,
  keepsAllTodoLists,
  keepsOnlyChoices,
  knowsPeopleByOrder,
  parseSettings,
  serializeSettings,
  withAllTodoLists,
  withPeopleByOrder,
} from '../domain/sync-window.ts';
import { dayIn } from '../domain/zoned-day.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { RunSyncDeps, SavedDrive } from '../use-cases/run-sync.ts';
import { renderSourceStart, renderSourceStop, renderSourceAlive, renderSourceWait, renderWaitRefused } from '../presenter/render-picker.ts';
import { createPacedStates } from '../use-cases/paced-states.ts';
import type { SaveState } from '../use-cases/paced-states.ts';
import { createAsideLedger } from '../use-cases/aside-ledger.ts';
import { withCursorFiles } from '../use-cases/cursor-files.ts';
import { withGivenUpAgain } from '../use-cases/given-up-again.ts';
import { withLostMailOwed } from '../use-cases/lost-mail-owed.ts';
import { removableWithinKb, withinKb } from '../use-cases/kb-bounds.ts';
import { withKbRoot } from '../use-cases/rooted-files.ts';
import { createRenewStates, withRenewed } from '../use-cases/renew-states.ts';
import type { RenewedState } from '../use-cases/renew-states.ts';
import { createRereadStore } from '../use-cases/reread-sources.ts';
import type { StepError } from '../use-cases/ports/step-error.ts';
import { STATE_FILE_NAME, refusedState } from '../use-cases/state-file.ts';
import { foldersOf, namedIn } from '../domain/folder-owner.ts';
import type { FiledKind } from '../domain/folder-owner.ts';
import type { SyncGroupInput } from '../use-cases/sync-group.ts';
import type { SyncPlanInput } from '../use-cases/sync-plan.ts';
import { createSplitTeams } from '../use-cases/split-teams.ts';
import { createPlaceSource } from '../use-cases/place-source.ts';
import type { Placing } from '../use-cases/place-source.ts';
import { createOwnerOf, heldFolder } from '../use-cases/folder-owner.ts';
import type { OwnerOf, PlaceDeps } from '../use-cases/folder-owner.ts';
import { createRepairs, createSyncRepaired, wordsLine } from '../use-cases/repairs.ts';
import { createNoteTexts } from '../use-cases/note-texts.ts';
import { createOldCopies } from '../use-cases/old-copies.ts';
import { createWordGuard } from '../use-cases/word-guard.ts';
import { createRunDay } from '../use-cases/run-day.ts';
import { createRunRefusals } from '../use-cases/run-refusals.ts';
import { withSteadyWrites } from '../use-cases/steady-files.ts';
import { createUnrecordedNotes } from '../use-cases/unrecorded-notes.ts';
import type { Config } from './config.ts';
import { keepZone } from './kept-zone.ts';
import { readSettings } from './old-names.ts';
import { pickerView } from './picker-view.ts';
import { createWatchSources, silenceFor, whileRunning } from './watch-sources.ts';

export type BuiltDeps = {
  readonly runSync: UpdateWhenStale;
  readonly runPrune: RunPrune;
  readonly getOne: GetOne;
  readonly logger: Logger;
};

export type DepOverrides = {
  readonly logger?: Logger;
  readonly files?: Files;
  // How a prune deletes, how the change file of a run grows and how an old run folder goes. A test that has its own disk gives them.
  readonly pruneDisk?: PruneDisk;
  readonly runFolders?: { readonly appendText: AppendText; readonly removeFolder: RemoveFolder };
  // What is in a folder of the copy. A test that has its own disk gives it.
  readonly tree?: PruneDisk['tree'];
  readonly reader?: DriveReader;
  readonly mail?: MailReader;
  readonly group?: GroupReader;
  readonly todo?: TodoReader;
  readonly team?: TeamReader;
  readonly people?: PeopleReader;
  readonly calendar?: CalendarReader;
  readonly chat?: ChatReader;
  readonly notebook?: NotebookReader;
  readonly list?: ListReader;
  readonly plan?: PlanReader;
  readonly prompt?: Prompt;
  readonly clock?: Clock;
  readonly progress?: Progress & Partial<Pick<RunProgress, 'aside'>>;
  // The commands of the libraries, and the child process that converts a file: a test of the readers
  // built here gives both, so it asks nothing of Microsoft and starts no process.
  readonly api?: MarcelApi;
  readonly child?: ChildConversion;
  // Goes in front of each change on the disk (`lock-guard.ts`).
  readonly beforeWrite?: () => Promise<void>;
  // The clock in milliseconds that says how long a save of a record took. A test gives one on which each save is slow.
  readonly saveClock?: () => number;
};

const NO_LOOK = async (): Promise<void> => undefined;

// Every conversion of a file on disk, a zip, a part of a saved email, the text of a rendered deck,
// runs in a child process with the time limit, the way a downloaded file does.
const withChildConversion = (registry: Readonly<Partial<Record<string, MarcelCommand>>>, child: ChildConversion): Readonly<Partial<Record<string, MarcelCommand>>> => {
  const local = registry['convert-local-file-to-markdown'];
  return local === undefined ? registry : { ...registry, 'convert-local-file-to-markdown': { ...local, executeLocal: async (_fs, params) => child.path(params) } };
};

// The token comes from the sign-in of `ask-marcel-office-auth login`, through its token helper.
// `interactive: false` keeps a lapsed sign-in from opening a browser when no person is at the
// computer: the helper stops in 90 seconds at most, and the call fails with an auth error the run
// reports, which is what a scheduled `update` needs.
const realApi = (child: ChildConversion, logger: Logger, interactive: boolean): MarcelApi => {
  const status = createStderrStatus();
  const read = withChildConversion(commands as Readonly<Partial<Record<string, MarcelCommand>>>, child);
  const registry = withPdfRenders(read, writeCommands as Readonly<Partial<Record<string, MarcelCommand>>>, createWriteClient({ interactive }));
  return { graph: createReadClient({ interactive }), fs: createLocalFileReader(), commands: registry, notify: status, warn: logger.warn, convertBytes: child.bytes };
};

const realWaits = (prompt: Prompt, progress: RunProgress, clock: Clock, config: Config, sleep: (ms: number) => Promise<void>): SourceWaits => {
  const show = (line: string): void => progress.aside(() => prompt.show(line));
  return createSourceWaits({
    now: () => performance.now(),
    sleep,
    every: (ms, look) => {
      const timer = setInterval(look, ms);
      return () => clearInterval(timer);
    },
    silenceMs: silenceFor(config),
    say: {
      wait: (kind, ms) => show(renderSourceWait(clock.nowIso(), kind, ms)),
      refused: (kind, ms) => show(renderWaitRefused(clock.nowIso(), kind, ms)),
      alive: (kind) => show(renderSourceAlive(clock.nowIso(), kind, progress.counted().done, progress.counted().total)),
      stop: (kind) => show(renderSourceStop(clock.nowIso(), kind)),
    },
  });
};

// Told of a state that is there and that the disk refuses: it holds what is asked for, and nobody knows what.
type Refused = (error: StepError) => void;

const textOrRefusal = async (files: Files, path: string, refused?: Refused): ReturnType<Files['readText']> => {
  const text = await files.readText(path);
  if (!text.ok && text.error.kind !== 'not-found') refused?.(refusedState(text.error));
  return text;
};

// Resolved the same way the sync itself resolves it: two sites can share a display name, and the
// name alone would hand the second site the first one's libraries to refresh.
const createSavedDrives =
  (files: Files, logger: Logger, kbRoot: string, ownerOf: OwnerOf) =>
  async (site: SiteRef, refused?: Refused): Promise<ReadonlyArray<SavedDrive>> => {
    const placed = await resolveSite({ files, logger, kbRoot, ownerOf }, site);
    if (!placed.ok) refused?.(placed.error);
    return Object.entries(placed.ok ? placed.value.state.drives : {}).map(([id, drive]) => ({ id, name: drive.name, ...(drive.pending.length === 0 ? {} : { queued: true }) }));
  };

// The state file of a source, in the folder whose record names it: two sources can have one name.
const statePathOf = async (places: PlaceDeps, kind: FiledKind, { id, name }: { readonly id: string; readonly name: string }): Promise<string> => {
  const folders = foldersOf({ kind, id, name });
  return `${places.kbRoot}/${(await heldFolder(places, { kind, id, name }, folders)) ?? folders.plain}/${STATE_FILE_NAME}`;
};

// The channels the earlier run recorded for this team, read off its own state file, the way a
// site's libraries are. A state that cannot be read answers no channels, and `syncTeam` refuses to
// run on none, which is the honest outcome for a team whose record is gone.
const createSavedChannels =
  (files: Files, places: PlaceDeps) =>
  async (team: TeamSummary, refused?: Refused): Promise<ReadonlyArray<ChannelSummary>> => {
    const text = await textOrRefusal(files, await statePathOf(places, 'team', team), refused);
    if (!text.ok) return [];
    const parsed = parseJson(text.value);
    const state = parsed.ok ? parseTeamState(parsed.value) : parsed;
    return state.ok && state.value.source.id === team.id ? Object.entries(state.value.channels).map(([id, channel]) => ({ id, name: channel.name })) : [];
  };

// The plan as its own state file recorded it, found the way a notebook is.
const createSavedPlan =
  (files: Files, places: PlaceDeps) =>
  async (source: { readonly id: string; readonly name: string }, refused?: Refused): Promise<Plan | undefined> => {
    const text = await textOrRefusal(files, await statePathOf(places, 'plan', source), refused);
    if (!text.ok) return undefined;
    const parsed = parseJson(text.value);
    const state = parsed.ok ? parsePlanState(parsed.value) : parsed;
    return state.ok && state.value.plan.id === source.id ? state.value.plan : undefined;
  };

// The notebook as its own state file recorded it, site and all.
const createSavedNotebook =
  (files: Files, places: PlaceDeps) =>
  async (source: { readonly id: string; readonly name: string }, refused?: Refused): Promise<Notebook | undefined> => {
    const text = await textOrRefusal(files, await statePathOf(places, 'notebook', source), refused);
    if (!text.ok) return undefined;
    const parsed = parseJson(text.value);
    const state = parsed.ok ? parseNotebookState(parsed.value) : parsed;
    return state.ok && state.value.notebook.id === source.id ? state.value.notebook : undefined;
  };

// Kept beside the knowledge base it describes, so clearing `kb/` clears it too: a list of sites is
// only ever a convenience, never something to carry over a deliberate reset.
const SITE_CACHE_FILE = '.sites.json';

type SiteCacheStore = {
  readonly cached: () => Promise<SiteCache | undefined>;
  readonly remember: (sites: ReadonlyArray<SiteSummary>, short: ReadonlyArray<SiteListPart>, told?: ToldLeftOut) => Promise<void>;
};

const siteCacheAt = (files: Files, kbRoot: string, clock: Clock): SiteCacheStore => ({
  cached: async (): Promise<SiteCache | undefined> => {
    const text = await files.readText(`${kbRoot}/${SITE_CACHE_FILE}`);
    return text.ok ? parseSiteCache(text.value) : undefined;
  },
  // A list that came short never takes the place of a longer one: the next choice is drawn from it. What the
  // person was told is kept all the same.
  remember: async (sites: ReadonlyArray<SiteSummary>, short: ReadonlyArray<SiteListPart>, told?: ToldLeftOut): Promise<void> => {
    const path = `${kbRoot}/${SITE_CACHE_FILE}`;
    const before = await files.readText(path);
    const held = before.ok ? parseSiteCache(before.value) : undefined;
    if (short.length > 0 && held !== undefined && held.sites.length > sites.length) {
      await files.writeText(path, serializeSiteCache(held.sites, held.listedAt, held.short, told));
      return;
    }
    await files.writeText(path, serializeSiteCache(sites, clock.nowIso(), short, told));
  },
});

// Kept beside the knowledge base, like the list of sites: clearing `kb/` starts over, and the next run
// asks again how far back to reach. Unlike that list it is read strictly, since a day mistyped by
// hand must stop a run rather than let it sync everything. The zone of the run is kept with it.
const sinceAt = (files: Files, logger: Logger, kbRoot: string, zone: string): Pick<RunSyncDeps, 'storedSince' | 'rememberSince'> => {
  const path = `${kbRoot}/${SETTINGS_FILE}`;
  return {
    storedSince: async () => {
      const kept = await readSettings(files, kbRoot);
      if (!kept.ok) return kept.error.kind === 'not-found' ? ok(undefined) : err({ step: 'readSince', cause: kept.error.kind, message: kept.error.message });
      if (keepsOnlyChoices(kept.value.text)) return ok(undefined);
      const since = parseSettings(kept.value.text);
      return since.ok
        ? since
        : err({ step: 'readSince', cause: since.error.kind, message: `${kept.value.path} does not say ${REACH_SHAPE}; run with --since or --since-days to set it again` });
    },
    // A reach that cannot be kept is asked for again next run, so the run itself goes on.
    rememberSince: async (since) => {
      const before = await files.readText(path);
      const unread = !before.ok && before.error.kind !== 'not-found';
      const settings = before.ok ? before.value : undefined;
      const written = unread ? before : await files.writeText(path, withPruneKeysOf(settings, serializeSettings(since, zone)));
      if (!written.ok) logger.warn('since.unkept', { cause: written.error.kind });
    },
  };
};

// One choice in the same file. Settings that cannot be read are left as they are.
type Choice = { readonly isKept: (text: string) => boolean; readonly added: (text: string | undefined) => string; readonly unkept: string };

const ALL_TODO_LISTS: Choice = { isKept: keepsAllTodoLists, added: withAllTodoLists, unkept: 'todo-lists.unkept' };

const PEOPLE_BY_ORDER: Choice = { isKept: knowsPeopleByOrder, added: withPeopleByOrder, unkept: 'people-notice.unkept' };

const choiceAt = (files: Files, logger: Logger, kbRoot: string, choice: Choice): { readonly kept: () => Promise<boolean>; readonly keep: () => Promise<void> } => ({
  kept: async () => {
    const settings = await readSettings(files, kbRoot);
    return settings.ok && choice.isKept(settings.value.text);
  },
  keep: async () => {
    const path = `${kbRoot}/${SETTINGS_FILE}`;
    const before = await files.readText(path);
    const unread = !before.ok && before.error.kind !== 'not-found';
    const settings = before.ok ? before.value : undefined;
    const written = unread ? before : await files.writeText(path, choice.added(settings));
    if (!written.ok) logger.warn(choice.unkept, { cause: written.error.kind });
  },
});

const PRUNE_VIEW: PruneView = { line: renderPruneLine, source: renderPruneSource, total: renderPruneTotal, ownWords: renderPruneOwnWords };

// The part a test handed in, or the real one, built only when none was: every part of the run
// takes the same choice, so it is made in one place rather than once a part.
const given = <T>(override: T | undefined, build: () => T): T => override ?? build();

export const buildDeps = (config: Config, overrides: DepOverrides = {}): BuiltDeps => {
  const logger = given(overrides.logger, () => createWinstonLogger(config.logLevel));
  const clock = given(overrides.clock, () => createSystemClock());
  // Every part of the run writes through these: a note is written only when its text changed, the run
  // time and delta cursors of a sync go to a file beside its state, and a file that lands at a path the
  // ledger holds takes that path out of it. A run that found nothing new then changes no file but those
  // cursor files. The ledger lists the files a source lets go that would not move under the archive:
  // moved again before each run, and named in the report of the run. Each state names the folder it
  // was written in, and reads with its paths in this one. Under them all, no file outside the knowledge
  // base is read, written or moved.
  const real = createDisk(
    given(overrides.beforeWrite, () => NO_LOOK),
    config.kbRoot
  );
  const disk = withinKb(
    given(overrides.files, () => real.files),
    config.kbRoot
  );
  const repairs = createRepairs();
  const unrecorded = createUnrecordedNotes(withKbRoot(disk, config.kbRoot), config.kbRoot);
  const texts = createNoteTexts({ files: disk, kbRoot: config.kbRoot, logger, now: () => performance.now() });
  const words = createWordGuard({ texts, copyOf: createOldCopies({ files: disk, clock, kbRoot: config.kbRoot, repairs }), kbRoot: config.kbRoot });
  const kept = withKbRoot(
    withLostMailOwed(withGivenUpAgain(withCursorFiles(withSteadyWrites(disk, { clock, kbRoot: config.kbRoot, repairs, unrecorded, words }), logger))),
    config.kbRoot
  );
  // A file a prune could not delete is deleted at the start of a later run, only inside the knowledge base.
  const removable = removableWithinKb(
    given(overrides.pruneDisk?.remove, () => real.removeFile),
    config.kbRoot
  );
  // The text of a deleted note leaves the record too.
  const removeWith = async (remove: RemoveFile, path: string): ReturnType<RemoveFile> => {
    const gone = await remove(path);
    if (gone.ok) await texts.removed(path);
    return gone;
  };
  const removeFile: RemoveFile = async (path) => removeWith(removable, path);
  const states = createPacedStates(
    kept,
    given(overrides.saveClock, () => () => performance.now())
  );
  const ledger = createAsideLedger(states.files, { clock, logger, kbRoot: config.kbRoot, timezone: config.timezone, removeFile });
  // Constructing the API reaches nothing: the sign-in ladder only runs on the first Graph call.
  const child = given(overrides.child, () => createChildConversion({ spawn: createBunSpawn(), timeoutMs: config.convertTimeoutSeconds * 1000, scratch: tmpdir() }));
  const prompt = given(overrides.prompt, () => createStdinPrompt(() => console));
  const progress = withCount(given(overrides.progress, () => createStderrProgress()));
  const graph = given(overrides.api, () => realApi(child, logger, config.interactive));
  const waits = realWaits(prompt, progress, clock, config, graph.sleep ?? (async (ms) => Bun.sleep(ms)));
  // What a source changes on disk goes through `onDisk`, so one that stopped changes nothing more.
  const refusals = createRunRefusals();
  const files = refusals.over(whileRunning(ledger.files, waits));
  const writeDown: typeof ledger.writeDown = async (...given) => waits.onDisk(async () => ledger.writeDown(...given));
  const saveState: SaveState = async (path, text) => waits.onDisk(async () => states.save(path, text));
  // What a repair saves before notes are written on the word of it.
  const saveNow: SaveState = async (path, text) => waits.onDisk(async () => states.saveNow(path, text));
  const converts = graph.convertBytes ?? child.bytes;
  const convertBytes: ConvertBytes = async (...given) => waits.here(async () => converts(...given));
  const api = { ...graph, waits, ...(graph.convertBytes === undefined ? {} : { convertBytes }) };
  const reader = given(overrides.reader, () => createDriveReaderFromApi(api));
  // Counts the refusals in a row, for each source by itself.
  const lastTries = createLastTries(withoutWaits);
  const mail = given(overrides.mail, () => createMailReaderFromCall(createMarcelCall(api), convertBytes));
  const pathBudget = config.pathBudget;
  const htmlToMarkdown = createHtmlToMarkdown(convertBytes);
  const convertFile = createConvertFile({ reader, files, clock, logger, progress, pathBudget, htmlToMarkdown });
  const givenDisk = given(overrides.pruneDisk, () => createPruneDisk(removable));
  const pruneDisk: PruneDisk = { ...givenDisk, remove: async (path) => removeWith(givenDisk.remove, path) };
  const ownerOf = createOwnerOf({ files, tree: overrides.tree ?? pruneDisk.tree, kbRoot: config.kbRoot });
  const places = { ownerOf, files, kbRoot: config.kbRoot };
  const syncSite = lastTries.fromZero(
    createSyncSite({ ownerOf, saveState, repairs, lastTries, reader, files, convertFile, clock, logger, progress, kbRoot: config.kbRoot, timezone: config.timezone, writeDown })
  );
  const listSyncedSources = createListSyncedSources({ files, logger, kbRoot: config.kbRoot });
  const convertAttachment = createConvertAttachment({
    reader: mail,
    files,
    logger,
    unpackArchive: reader.localArchive,
    convertLocal: reader.localMarkdown,
    pathBudget,
    htmlToMarkdown,
  });
  // Hoisted only to keep the call below on one line: Bun reports the inner lines of a multi-line
  // expression as never executed, so splitting it reads as coverage lost. See the comment further
  // down and the journal entry for the same trap in `progress-bar.ts`.
  const mailboxRoot = `${config.kbRoot}/Mailbox`;
  const renderThread = createRenderThread({
    reader: mail,
    drive: reader,
    files,
    convertAttachment,
    convertFile,
    clock,
    logger,
    progress,
    mailboxRoot,
    sourceName: MAILBOX_NAME,
    timezone: config.timezone,
    pathBudget,
    kbRoot: config.kbRoot,
  });
  // One conversation fetched by `get` is written the way the mailbox writes a thread, under a root of
  // its own that holds no state, so no later update reads it as a synced mailbox.
  const pickedRoot = `${config.kbRoot}/${PICKED_MAILBOX}`;
  const renderPicked = createRenderThread({
    reader: mail,
    drive: reader,
    files,
    convertAttachment,
    convertFile,
    clock,
    logger,
    progress,
    mailboxRoot: pickedRoot,
    sourceName: MAILBOX_NAME,
    timezone: config.timezone,
    pathBudget,
    kbRoot: config.kbRoot,
  });
  const fetchOne = createGetOne({
    getFile: createGetFile({ drive: reader, convertFile, kbRoot: config.kbRoot, pathBudget }),
    getMail: createGetMail({ reader: mail, renderThread: renderPicked, mailboxRoot: pickedRoot }),
    // A file of the disk is read with no Graph call, so this get needs no sign-in.
    getLocal: createGetLocal({
      local: createBunLocalFiles(),
      convertFor: (path) => createConvertFile({ reader: createDiskFileReader(createMarcelCall(api), path), files, clock, logger, progress, pathBudget, htmlToMarkdown }),
      kbRoot: config.kbRoot,
    }),
  });
  // What asks again, on two later days, for a linked file that the source refused.
  const refusedLinks = { lastTries, probe: reader, files, clock, logger, answers: new Map() };
  const syncMailbox = lastTries.fromZero(
    createSyncMailbox({
      saveState,
      lastTries,
      reader: mail,
      files,
      renderThread,
      clock,
      logger,
      progress,
      kbRoot: config.kbRoot,
      timezone: config.timezone,
      writeDown,
      refusedLinks,
      repairs,
    })
  );
  // A group inbox reads through its own commands but renders through the same path, so it gets the
  // same converters with the group reader underneath them, and a renderer per group because each
  // one writes into its own folder.
  const group = given(overrides.group, () => createGroupReaderFromCall(createMarcelCall(api), convertBytes));
  const convertGroupAttachment = createConvertAttachment({
    reader: group,
    files,
    logger,
    unpackArchive: reader.localArchive,
    convertLocal: reader.localMarkdown,
    pathBudget,
    htmlToMarkdown,
  });
  const renderGroupThreadFor = (root: string, name: string): ReturnType<typeof createRenderThread> =>
    createRenderThread({
      reader: group,
      drive: reader,
      files,
      convertAttachment: convertGroupAttachment,
      convertFile,
      clock,
      logger,
      progress,
      mailboxRoot: root,
      sourceName: name,
      timezone: config.timezone,
      pathBudget,
      kbRoot: config.kbRoot,
    });
  const syncGroup = lastTries.fromZero(
    createSyncGroup({
      saveState,
      lastTries,
      reader: group,
      files,
      renderThreadFor: renderGroupThreadFor,
      clock,
      logger,
      progress,
      kbRoot: config.kbRoot,
      writeDown,
      refusedLinks,
      repairs,
    })
  );
  // A task is text with nothing hanging off it, so it needs none of the conversion machinery the
  // other sources are built out of: the reader, somewhere to write, and a clock to stamp it.
  const todo = given(overrides.todo, () => createTodoReaderFromCall(createMarcelCall(api), config.timezone));
  const syncTodo = createSyncTodo({ reader: todo, files, clock, logger, progress, kbRoot: config.kbRoot, pathBudget, writeDown });
  // A channel post renders through the library, the way a mail message does, so a team needs the
  // reader, somewhere to write, and a clock, and none of the conversion machinery.
  const team = given(overrides.team, () => createTeamReaderFromCall(createMarcelCall(api)));
  const syncTeam = lastTries.fromZero(
    createSyncTeam({ saveState, lastTries, reader: team, files, clock, logger, progress, kbRoot: config.kbRoot, pathBudget, timezone: config.timezone, writeDown })
  );
  // The directory is enumerated through the Teams, so it borrows the team reader's listing.
  const people = given(overrides.people, () => createPeopleReaderFromCall(createMarcelCall(api)));
  const syncPeople = createSyncPeople({ reader: people, teams: team, files, clock, logger, progress, kbRoot: config.kbRoot, pathBudget, writeDown });
  // The calendar counts its days where the mailbox counts them.
  const calendar = given(overrides.calendar, () => createCalendarReaderFromCall(createMarcelCall(api), convertBytes));
  const syncCalendar = lastTries.fromZero(
    createSyncCalendar({ repairs, lastTries, reader: calendar, files, saveNow, clock, logger, progress, kbRoot: config.kbRoot, timezone: config.timezone, pathBudget, writeDown })
  );
  // A chat pulls the files its messages shared the way a mail thread pulls a linked file, so it takes
  // the drive reader and the converter the libraries use.
  const chat = given(overrides.chat, () => createChatReaderFromCall(createMarcelCall(api), convertBytes));
  const syncChats = lastTries.fromZero(
    createSyncChats({
      repairs,
      saveState,
      lastTries,
      reader: chat,
      drive: reader,
      convertFile,
      files,
      clock,
      logger,
      progress,
      kbRoot: config.kbRoot,
      timezone: config.timezone,
      pathBudget,
      writeDown,
      refusedLinks,
    })
  );
  // What version 0.3.0 left out of the files beside the cards, taken from the disk with no Graph call.
  const bringPictures = createBringPictures({
    repairs,
    files,
    saveState: saveNow,
    logger,
    progress,
    kbRoot: config.kbRoot,
    localMarkdown: reader.localMarkdown,
    sizeOf: pruneDisk.sizeOf,
    localImages: async (path) => createDiskFileReader(createMarcelCall(api), path).images({ driveId: '', itemId: '' }),
  });
  // The quoted mails that version 0.3.0 cut out of the mails that a zip or a saved mail carried, from the disk.
  const mendSources = createMendSources({ repairs, files, saveState: saveNow, logger, reader, kbRoot: config.kbRoot });
  const chosen = createChosenStore(files, config.kbRoot);
  const renewStates = createRenewStates({ files, clock, kbRoot: config.kbRoot, chosen, repairs, rereads: createRereadStore(files, config.kbRoot), refusals });
  const splitTeams = createSplitTeams({ files, kbRoot: config.kbRoot, chosen, teams: team });
  const repaired = <I extends Pick<RunFiles, 'beforeStop'> & { readonly dryRun: boolean }, E>(
    sync: (input: I) => Promise<Result<SourceRun, E>>
  ): ((input: I) => Promise<Result<SourceRun, E>>) => {
    const kept = createSyncRepaired({ repairs, words, kbRoot: config.kbRoot, sync });
    return async (input) => {
      if (!input.dryRun) await renewStates.started();
      const done = await kept(input);
      if (done.ok && !input.dryRun) await renewStates.ended(done.value);
      return done;
    };
  };
  // Both passes over the files on the disk, and then the sync of the source.
  const afterPasses = <I extends Pick<RunFiles, 'beforeStop'> & { readonly dryRun: boolean }>(
    kind: keyof typeof mendSources,
    stateOf: (input: I) => string,
    sync: (input: I) => Promise<Result<SourceRun, StepError>>
  ): ((input: I) => Promise<Result<SourceRun, StepError>>) =>
    repaired(
      createSyncMended({
        kbRoot: config.kbRoot,
        mendFirst: async (input: I) => mendSources[kind](stateOf(input)),
        sync: async (input: I) => syncAfter(input, async () => bringPictures[kind](stateOf(input)), sync),
      })
    );
  const notebook = given(overrides.notebook, () => createNotebookReaderFromCall(createMarcelCall(api)));
  const syncNotebook = lastTries.fromZero(
    createSyncNotebook({ ownerOf, lastTries, reader: notebook, files, clock, logger, progress, kbRoot: config.kbRoot, pathBudget, writeDown })
  );
  const list = given(overrides.list, () => createListReaderFromCall(createMarcelCall(api)));
  const syncLists = createSyncLists({ reader: list, files, clock, logger, progress, kbRoot: config.kbRoot, pathBudget, writeDown });
  const plan = given(overrides.plan, () => createPlanReaderFromCall(createMarcelCall(api), config.timezone));
  const syncPlan = lastTries.fromZero(createSyncPlan({ repairs, lastTries, reader: plan, files, clock, logger, progress, kbRoot: config.kbRoot, pathBudget, writeDown }));
  const savedDrives = createSavedDrives(files, logger, config.kbRoot, ownerOf);
  const { cached: cachedSites, remember: rememberSites } = siteCacheAt(files, config.kbRoot, clock);
  // Kept to few lines on purpose: Bun's line coverage reports the inner lines of a multi-line
  // expression as never executed, so spreading this call out reads as a third of the file going
  // uncovered. See the journal entry for the same trap in `progress-bar.ts`.
  const writeReport = createWriteGlobalReport({ files, clock, logger, listSyncedSources, kbRoot: config.kbRoot, stuckFiles: ledger.stuck });
  let renewed: ReadonlyArray<RenewedState> = [];
  const writeGlobalReport: WriteGlobalReport = async (input) => {
    const path = await writeReport({ ...input, ran: withRenewed(input.ran, renewed) });
    if (path !== undefined) await bringPictures.reported();
    return path;
  };
  // Said before the first line of the run, since each day the run counts depends on it.
  const warnOfZone = (): void => {
    if (config.zoneWarning !== undefined) prompt.show(config.zoneWarning);
  };
  const place = createPlaceSource(places);
  // A plan with a new title comes from the folder of its former one.
  const planPlace: Placing<SyncPlanInput> = {
    sourceOf: ({ plan: { id, title } }) => ({ kind: 'plan', id, name: title }),
    formerOf: ({ plan: { id, title }, formerTitle = title }) => ({ kind: 'plan', id, name: formerTitle }),
    into: (input, folder, formerFolder) => ({ ...input, folder, formerFolder }),
  };
  // A To Do list made again under the name of one that is gone takes over its folder.
  const isListGone = async (folder: string): Promise<boolean> => {
    const [state, lists] = [await files.readText(`${config.kbRoot}/${folder}/${STATE_FILE_NAME}`), await todo.taskLists()];
    const held = state.ok ? namedIn(folder, state.value) : undefined;
    return held !== undefined && lists.ok && !lists.value.some(({ id }) => id === held);
  };
  const seconds = createSourceSeconds({ now: () => performance.now(), prompt, view: pickerView });
  const watched = createWatchSources({
    waits,
    states,
    started: (kind) => prompt.show(renderSourceStart(clock.nowIso(), kind)),
    ended: texts.save,
    stopped: progress.done,
  });
  const reach = sinceAt(files, logger, config.kbRoot, config.timezone);
  const run = createRunSync({
    reader,
    prompt,
    view: pickerView,
    logger,
    syncSite: seconds.timed('site', watched('site', repaired(syncSite))),
    listSyncedSources,
    savedDrives,
    syncMailbox: seconds.timed(
      'mailbox',
      watched(
        'mailbox',
        afterPasses('mailbox', () => mailStatePath(config.kbRoot), syncMailbox)
      )
    ),
    syncGroup: seconds.timed(
      'group',
      watched(
        'group',
        place(
          { sourceOf: ({ group: { id, name } }) => ({ kind: 'group', id, name }), into: (input, folder) => ({ ...input, group: { ...input.group, folder } }) },
          afterPasses('group', (input: SyncGroupInput) => `${groupRoot(config.kbRoot, input.group)}/${GROUP_STATE_FILE}`, syncGroup)
        )
      )
    ),
    syncTodo: seconds.timed(
      'todo',
      watched(
        'todo',
        place(
          { sourceOf: ({ list: { id, name } }) => ({ kind: 'todo', id, name }), into: (input, folder) => ({ ...input, list: { ...input.list, folder } }), isGone: isListGone },
          repaired(syncTodo)
        )
      )
    ),
    syncTeam: seconds.timed(
      'team',
      watched(
        'team',
        place({ sourceOf: ({ team: { id, name } }) => ({ kind: 'team', id, name }), into: (input, folder) => ({ ...input, team: { ...input.team, folder } }) }, repaired(syncTeam))
      )
    ),
    syncPeople: seconds.timed('people', watched('people', repaired(syncPeople))),
    syncCalendar: seconds.timed('calendar', watched('calendar', repaired(syncCalendar))),
    syncChats: seconds.timed(
      'chats',
      watched(
        'chats',
        afterPasses('chats', () => `${chatsRoot(config.kbRoot)}/${CHATS_STATE_FILE}`, syncChats)
      )
    ),
    syncNotebook: seconds.timed('notebook', watched('notebook', repaired(syncNotebook))),
    syncLists: seconds.timed(
      'lists',
      watched(
        'lists',
        place(
          { sourceOf: ({ site: { id, name } }) => ({ kind: 'lists', id, name }), into: (input, folder) => ({ ...input, site: { ...input.site, folder } }) },
          repaired(syncLists)
        )
      )
    ),
    syncPlan: seconds.timed('plan', watched('plan', place(planPlace, repaired(syncPlan)))),
    plans: plan,
    savedPlan: createSavedPlan(files, places),
    notebooks: notebook,
    savedNotebook: createSavedNotebook(files, places),
    groups: group,
    todo,
    teams: team,
    savedChannels: createSavedChannels(files, places),
    cachedSites,
    rememberSites,
    ...reach,
    allTodoLists: choiceAt(files, logger, config.kbRoot, ALL_TODO_LISTS),
    peopleByOrder: choiceAt(files, logger, config.kbRoot, PEOPLE_BY_ORDER),
    chosen,
    today: () => dayIn(clock.nowIso(), config.timezone),
    writeGlobalReport,
  });
  // Kept before the run starts, so a knowledge base made before the zone was kept keeps it from the
  // next run on, whatever that run does. The files that would not move under the archive are moved
  // again before any source writes. A dry run keeps and moves nothing.
  // The overall report is written after the last source, and so is what the start of the run wrote.
  // Answers with how many pages were not written after the sources.
  const endTexts = async (): Promise<number> => {
    const copied = wordsLine(config.kbRoot, words);
    if (copied !== undefined) prompt.show(copied);
    const refused = words.refusedPages();
    for (const { path, reason } of refused) prompt.show(`not written: ${config.kbRoot}/${path} (${reason})`);
    words.restart();
    await texts.save();
    return refused.length;
  };
  const runAll: RunSync = async (input) => {
    warnOfZone();
    const zoned = input.dryRun ? ok(undefined) : await keepZone(files, logger, config.kbRoot, config.timezone);
    if (!zoned.ok) return zoned;
    if (!input.dryRun) await ledger.retry();
    const states = input.dryRun ? ok([]) : await renewStates.renew();
    if (!states.ok) return states;
    const split = input.dryRun ? ok([]) : await splitTeams();
    if (!split.ok) return split;
    renewed = [...states.value, ...split.value];
    for (const { line } of renewed) prompt.show(line);
    const ran = await waits.between(async () => run(input));
    // Before the time of the update and before a prune, which can still be stopped.
    await texts.save();
    if (!input.dryRun) await renewStates.settle();
    seconds.show();
    return ran;
  };
  const runFolders = given(overrides.runFolders, () => ({ appendText: real.appendText, removeFolder: real.removeFolder }));
  // The change file and the problem file grow the same way: no row of a source that was stopped, and none
  // without a look at the lock.
  const { onDisk } = waits;
  const openChangeLog = createOpenChangeLog({
    ...runFolders,
    appendText: async (path, text) => onDisk(async () => runFolders.appendText(path, text)),
    files,
    logger,
    kbRoot: config.kbRoot,
  });
  // A prune reads the states through the same files as the syncs, and deletes only inside the knowledge base.
  const { start, today } = createRunDay(() => dayIn(clock.nowIso(), config.timezone));
  const prune = createPrune({
    files,
    disk: pruneDisk,
    logger,
    kbRoot: config.kbRoot,
    timezone: config.timezone,
    today,
    sources: listSyncedSources,
    owesDelete: ledger.owesDelete,
    storedSince: reach.storedSince,
  });
  const writeProblems = createWriteProblemFile({ files, logger, kbRoot: config.kbRoot });
  const updateWhenStale = createUpdateWhenStale({
    runSync: runAll,
    files,
    clock,
    logger,
    prompt,
    view: pickerView,
    kbRoot: config.kbRoot,
    openChangeLog,
    openProblemLog: createOpenProblemLog({ appendText: runFolders.appendText, onDisk, kbRoot: config.kbRoot }),
    writeProblems,
    prune,
    pruneView: PRUNE_VIEW,
  });
  const runSync: UpdateWhenStale = async (input) => {
    repairs.keepArchiveFrom(archiveKeptFrom(start(), input.prune), ledger.canDelete);
    const outcome = await updateWhenStale(input);
    return withUnwrittenPages(outcome, await endTexts());
  };
  const pruneAlone = createRunPrune({ prune, prompt, view: PRUNE_VIEW, openChangeLog, retry: ledger.retry, clock, changeFile: pickerView.changeFile });
  const runPrune: RunPrune = async (input) => {
    start();
    warnOfZone();
    const pruned = await pruneAlone(input);
    const stuck = await endTexts();
    if (!pruned.ok || stuck === 0) return pruned;
    return ok([...pruned.value, { source: 'pages', pruned: 0, kept: 0, bytes: 0, stuck, lines: [] }]);
  };
  // A `get` prints the path of its note and nothing else on stdout, so the warning goes to stderr, at the
  // level that is always shown.
  const getOne: GetOne = async (input) => {
    if (config.zoneWarning !== undefined) logger.error('zone.unknown', { warning: config.zoneWarning });
    const fetched = await fetchOne(input);
    await texts.save();
    return fetched;
  };
  return { logger, runSync, runPrune, getOne };
};
