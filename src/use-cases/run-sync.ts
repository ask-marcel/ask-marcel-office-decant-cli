import type { PickerRow, Selection, SyncedMark } from '../domain/picker.ts';
import { annotate, parseSelection } from '../domain/picker.ts';
import { kindOf, orderByKind } from '../domain/address-kind.ts';
import type { AddressKind } from '../domain/address-kind.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { SiteRef } from '../domain/site-state.ts';
import { MAILBOX_ID, MAILBOX_NAME } from '../domain/mail-state.ts';
import { PEOPLE_COMMAND, PEOPLE_ID, PEOPLE_NAME } from '../domain/people-state.ts';
import { CALENDAR_ID, CALENDAR_NAME } from '../domain/calendar-state.ts';
import { CHATS_SOURCE } from '../domain/chat-state.ts';
import { sourceKey, sourceLabel } from '../domain/sync-state.ts';
import type { SourceKind, SyncedSource } from '../domain/sync-state.ts';
import { inScope, isByOrderOnly, isTakenByUpdate } from '../domain/update-scope.ts';
import type { UpdateScope } from '../domain/update-scope.ts';
import { REACH_SHAPE, dayOf, parseReach, startDay } from '../domain/sync-window.ts';
import type { Reach } from '../domain/sync-window.ts';
import { CATEGORY_FOLDER } from '../domain/kb-category.ts';
import { followTodoLists } from '../domain/todo-follow.ts';
import type { HeldSource } from '../domain/todo-follow.ts';
import type { ListSyncedSources, UnusableSource } from './list-synced-sources.ts';
import { disambiguateSegment, idHash, safeSegment } from '../domain/kb-path.ts';
import type { DriveReader, DriveReaderError, DriveSummary, SiteSummary } from './ports/drive-reader.ts';
import type { Logger } from './ports/logger.ts';
import type { Prompt } from './ports/prompt.ts';
import type { PickerView } from './ports/picker-view.ts';
import type { StepError } from './ports/step-error.ts';
import type { RecordProblems } from './ports/record-problems.ts';
import type { ProblemSource } from '../domain/problem-row.ts';
import type { BesideItems, RunFiles } from './record-rows.ts';
import { mendedRemark } from '../domain/mended-notes.ts';
import type { GroupReader, GroupSummary } from './ports/group-reader.ts';
import type { TodoList, TodoReader } from './ports/todo-reader.ts';
import type { ChannelSummary, TeamReader, TeamSummary } from './ports/team-reader.ts';
import type { SyncGroup } from './sync-group.ts';
import type { SyncPeople } from './sync-people.ts';
import type { SyncCalendar } from './sync-calendar.ts';
import type { SyncChats } from './sync-chats.ts';
import type { SyncNotebook } from './sync-notebook.ts';
import type { SyncLists } from './sync-lists.ts';
import type { SyncPlan } from './sync-plan.ts';
import type { PlanReader } from './ports/plan-reader.ts';
import type { Plan } from '../domain/planner.ts';
import type { NotebookReader } from './ports/notebook-reader.ts';
import type { Notebook } from '../domain/onenote.ts';
import { namingRun, reportedOf, stoppedWith } from './stopped-run.ts';
import type { SyncTeam } from './sync-team.ts';
import type { SyncTodo } from './sync-todo.ts';
import type { SourceRun, SyncSite } from './sync-site.ts';
import type { SiteCache } from '../domain/site-cache.ts';
import type { SyncMailbox } from './sync-mailbox.ts';
import type { WriteGlobalReport } from './write-global-report.ts';
import type { ChosenStore } from './chosen-store.ts';
import { NO_FIRST_COPY, askedKey, lostParts, openFirstCopy, refusedParts, resolvedAsk, stopsTheRun } from './first-copy.ts';
import type { FirstCopy, SettledRun } from './first-copy.ts';
import { refusedStep } from './refused-step.ts';
import { idsOf, keptParts, partOf, refreshHolder, runInTurn, show, stoppedAfter } from './run-items.ts';
import type { Holder, Item, RunOutcome } from './run-items.ts';
import { EVERY, NAMES_NOTHING, askedOfShort, entriesOf, isAtRest, mergedShort, ofThese, sourceKindOf } from './chosen-entries.ts';
import type { Short } from './chosen-entries.ts';
import { isSiteListPart } from '../domain/site-list-part.ts';
import type { SitesLeftOut, ToldLeftOut } from '../domain/site-list-part.ts';
import { NOTHING_LEFT_OUT, isNothing, toldAfter, untold } from '../domain/site-list-part.ts';
import { isResting, notebookOf, planOf, siteOf, withAsked, withSource, withoutAsked } from '../domain/chosen-sources.ts';
import type { Asked, Chosen as ChosenFile, ChosenSource, Part } from '../domain/chosen-sources.ts';

// `queued` says that a run stopped before it had written every document that it had listed of the library.
export type SavedDrive = DriveSummary & { readonly queued?: true };

// Told of a record that is there and that the disk refuses, beside an answer of nothing.
type Refused = (error: StepError) => void;

export type RunSyncDeps = {
  readonly reader: DriveReader;
  readonly prompt: Prompt;
  // The words the run shows, from the presenter: the run decides what to say and when, not how.
  readonly view: PickerView;
  readonly logger: Logger;
  readonly syncSite: SyncSite;
  readonly listSyncedSources: ListSyncedSources;
  // The libraries a previous run chose for this site, so `update` repeats them without asking.
  readonly savedDrives: (site: SiteRef, refused?: Refused) => Promise<ReadonlyArray<SavedDrive>>;
  // What the last run listed, so this one draws its picker at once instead of waiting on Graph.
  readonly cachedSites: () => Promise<SiteCache | undefined>;
  readonly rememberSites: (sites: ReadonlyArray<SiteSummary>, short: ReadonlyArray<Part>, told?: ToldLeftOut) => Promise<void>;
  // How far back the runs reach, as an earlier run kept it: undefined when none ever was, refused
  // when the file keeping it says something that is not a reach.
  readonly storedSince: () => Promise<Result<Reach | undefined, StepError>>;
  // Kept for every run after this one. One that cannot be kept is asked for again on the next run.
  readonly rememberSince: (reach: Reach) => Promise<void>;
  // The day of this run, counted in the zone the knowledge base keeps: where a count of days starts.
  readonly today: () => string;
  readonly syncMailbox: SyncMailbox;
  readonly syncGroup: SyncGroup;
  readonly syncTodo: SyncTodo;
  readonly syncTeam: SyncTeam;
  readonly syncPeople: SyncPeople;
  readonly syncCalendar: SyncCalendar;
  readonly syncChats: SyncChats;
  readonly syncNotebook: SyncNotebook;
  readonly syncLists: SyncLists;
  readonly syncPlan: SyncPlan;
  // If every update takes every To Do list, and the way to keep that choice for later runs. Absent, an
  // update takes the lists that the store holds.
  readonly allTodoLists?: { readonly kept: () => Promise<boolean>; readonly keep: () => Promise<void> };
  // If this knowledge base was told that no plain update takes the people directory, and the way to keep
  // that it was. Absent, each update that leaves the directory out says it.
  readonly peopleByOrder?: { readonly kept: () => Promise<boolean>; readonly keep: () => Promise<void> };
  // Only the listing half of the group reader: choosing a source needs to know which groups can be
  // read, and reading one is the use-case's business, not the picker's.
  readonly groups: Pick<GroupReader, 'listGroups'>;
  // The listing half of the To Do reader, for the same reason: which lists exist is the picker's
  // business, and reading one is the use-case's.
  readonly todo: Pick<TodoReader, 'taskLists'>;
  // A team is chosen the way a site is, then asked which of its channels to take the way a site is
  // asked about its libraries, so the picker needs both listings and none of the reading.
  readonly teams: Pick<TeamReader, 'listTeams' | 'listChannels'>;
  // The channels a previous run chose for this team, so `update` repeats them without asking.
  readonly savedChannels: (team: TeamSummary, refused?: Refused) => Promise<ReadonlyArray<ChannelSummary>>;
  // The listing half of the notebook reader. A notebook is found through the sites the picker
  // already knows, so the listing takes those and asks each in turn.
  readonly notebooks: Pick<NotebookReader, 'listNotebooks'>;
  // The notebook as an earlier run recorded it, site and all, so `update` can reach it without
  // listing every site again.
  readonly savedNotebook: (source: { readonly id: string; readonly name: string }, refused?: Refused) => Promise<Notebook | undefined>;
  // The plans are found through the groups the picker already lists, and one named by id is
  // fetched outright, which is what a plan no listing answers for needs.
  readonly plans: Pick<PlanReader, 'listPlans' | 'plan'>;
  // The plan as an earlier run recorded it, so `update` can reach it without listing again.
  readonly savedPlan: (source: { readonly id: string; readonly name: string }, refused?: Refused) => Promise<Plan | undefined>;
  // What was chosen and is not in the copy yet. Absent, a run keeps none of it.
  readonly chosen?: ChosenStore;
  // One file naming what the whole run left behind, written once every source is done.
  readonly writeGlobalReport: WriteGlobalReport;
};

// A kind of source the command line can take whole, every one of it. The OneDrive is one, so it is
// not here.
export type WholeKind = 'site' | 'loop' | 'team' | 'group' | 'todo' | 'notebook' | 'lists' | 'plan';

// Each source writes in the two files of the run before it saves its state.
export type RunSyncInput = RunFiles & {
  readonly command: 'sync' | 'update';
  // Nobody answers a question of this run.
  readonly assumeYes?: boolean;
  // The kinds of source an update takes and leaves out. Absent, it takes every source it holds.
  readonly scope?: UpdateScope;
  readonly siteId?: string;
  readonly siteUrl?: string;
  readonly driveIds: ReadonlyArray<string>;
  readonly maxBytes: number;
  readonly concurrency: number;
  readonly dryRun: boolean;
  readonly mailbox?: boolean;
  readonly people?: boolean;
  readonly calendar?: boolean;
  // Follow every Teams chat from this run on.
  readonly chats?: boolean;
  // Follow one more Teams chat, named by its topic, by somebody in it, or by its id.
  readonly chat?: string;
  readonly onedrive?: boolean;
  readonly every?: ReadonlyArray<WholeKind>;
  readonly groupId?: string;
  readonly todoListId?: string;
  readonly teamId?: string;
  readonly notebookId?: string;
  // The site whose lists to sync, by name, id or address.
  readonly listsSite?: string;
  // The plan to sync, by its title among the plans listed or by its id.
  readonly planId?: string;
  // How far back to reach, a day or all, as `--since` named it. Kept for every run after this one,
  // in place of whatever an earlier run kept.
  readonly since?: string;
  // How far back to reach as a count of days, as `--since-days` named it: kept as the count, so each
  // run after this one starts that many days before its own day.
  readonly sinceDays?: number;
  // Ignore what was stored and list for real, for when a site is known to be new.
  readonly refresh?: boolean;
};

// A run that stops carries out the sources that did finish. They wrote their documents and their own
// reports, so a global report that omitted them would claim less happened than did; `ran` is what the
// run got through before the step named by the error. Absent on errors raised before any source ran.
export type RunFailure = StepError & { readonly ran?: ReadonlyArray<SourceRun> };

export type RunSync = (input: RunSyncInput) => Promise<Result<ReadonlyArray<SourceRun>, RunFailure>>;

const failed = (step: string, cause: string, message: string): Result<never, StepError> => err({ step, cause, message });

const syncedMarks = async (deps: RunSyncDeps): Promise<Readonly<Record<string, SyncedMark>>> => {
  const known = await deps.listSyncedSources();
  if (!known.ok) return {};
  return Object.fromEntries(known.value.map((source) => [sourceKey(source), { lastRun: source.lastRun, fileCount: source.fileCount }]));
};

const chooseLibraries = async (deps: RunSyncDeps, drives: ReadonlyArray<DriveSummary>): Promise<Result<ReadonlyArray<DriveSummary>, StepError>> => {
  const rows: ReadonlyArray<PickerRow> = drives.map((drive) => ({ id: drive.id, name: drive.name, webUrl: '' }));
  deps.prompt.show(deps.view.libraryPicker(rows));
  const chosen = parseSelection(await deps.prompt.ask('Libraries:'), drives.length);
  if (!chosen.ok) return failed('pickLibraries', chosen.error.kind, chosen.error.message);
  if (chosen.value.kind !== 'rows') return failed('pickLibraries', 'bad-choice', 'choose libraries by number, or all');
  return ok(chosen.value.indices.flatMap((index) => (drives[index] === undefined ? [] : [drives[index]])));
};

const chooseChannels = async (deps: RunSyncDeps, channels: ReadonlyArray<ChannelSummary>): Promise<Result<ReadonlyArray<ChannelSummary>, StepError>> => {
  const rows: ReadonlyArray<PickerRow> = channels.map((channel) => ({ id: channel.id, name: channel.name, webUrl: '' }));
  deps.prompt.show(deps.view.channelPicker(rows));
  const chosen = parseSelection(await deps.prompt.ask('Channels:'), channels.length);
  if (!chosen.ok) return failed('pickChannels', chosen.error.kind, chosen.error.message);
  if (chosen.value.kind !== 'rows') return failed('pickChannels', 'bad-choice', 'choose channels by number, or all');
  return ok(chosen.value.indices.flatMap((index) => (channels[index] === undefined ? [] : [channels[index]])));
};

// What names a source in the report.
type Own = Pick<ProblemSource, 'kind' | 'source'>;

// One source with the two files of the run. One that stops part way takes with its error what it recorded
// last, which is all that it could not get so far, and what it did beside its items. `own` names a source that can
// stop after such work and before it recorded anything.
const synced = async (input: RunSyncInput, source: (files: RunFiles) => Promise<Result<SourceRun, StepError>>, own?: Own): Promise<Result<SourceRun, StepError>> => {
  let saved: ProblemSource | undefined;
  const beside: BesideItems[] = [];
  const recordProblems: RecordProblems = async (problems) => {
    const landed = (): void => {
      saved = problems;
    };
    if (input.recordProblems !== undefined) return input.recordProblems(problems, landed);
    landed();
    return ok(undefined);
  };
  const beforeStop = (done: BesideItems): void => {
    beside.push(done);
  };
  const summary = await source({ recordChanges: input.recordChanges, recordProblems, beforeStop });
  if (summary.ok) return summary;
  const stopped = await stoppedWith(saved, own, beside);
  // Its other work was not in what it recorded. Refused by the disk, the report names it all the same.
  if (stopped.saved !== undefined) await recordProblems(stopped.saved);
  return err({ ...summary.error, ...stopped });
};

// The same rule a site's libraries follow: asked about only when this team is the one thing chosen.
const channelsFor = async (deps: RunSyncDeps, team: TeamSummary, ask: boolean): Promise<Result<ReadonlyArray<ChannelSummary>, StepError>> => {
  const channels = await deps.teams.listChannels(team.id);
  if (!channels.ok) return refusedStep('listChannels', channels.error);
  return ask ? chooseChannels(deps, channels.value) : ok(channels.value);
};

const showRemark = (deps: RunSyncDeps, name: string, done: Result<SourceRun, StepError>): void => {
  const remarks = done.ok ? [done.value.remark] : [mendedRemark(done.error.mended ?? 0, name), done.error.saved?.notes.putAside];
  for (const remark of remarks) if (remark !== undefined) deps.prompt.show(remark);
};

const syncOneTeam = async (deps: RunSyncDeps, input: RunSyncInput, team: TeamSummary, channels: ReadonlyArray<ChannelSummary>): Promise<Result<SourceRun, StepError>> => {
  deps.logger.info('team.started', { teamId: team.id, channels: channels.length });
  const summary = await synced(input, async (files) =>
    deps.syncTeam({
      team,
      channels,
      concurrency: input.concurrency,
      dryRun: input.dryRun,
      since: dayOf(input.since),
      ...files,
    })
  );
  if (summary.ok) deps.prompt.show(deps.view.summary(team.name, summary.value.summary, input.dryRun));
  showRemark(deps, team.name, summary);
  return summary;
};

// `ask` is false once more than one site was chosen: putting the library question to the operator
// once per site is exactly what choosing them together was meant to avoid, so every library is taken.
const librariesFor = async (deps: RunSyncDeps, site: SiteRef, wanted: ReadonlyArray<string>, ask: boolean): Promise<Result<ReadonlyArray<DriveSummary>, StepError>> => {
  const drives = await deps.reader.listDrives(site.id);
  if (!drives.ok) return refusedStep('listDrives', drives.error);
  if (wanted.length > 0) return ok(drives.value.filter((drive) => wanted.includes(drive.id)));
  return ask ? chooseLibraries(deps, drives.value) : ok(drives.value);
};

const syncOne = async (deps: RunSyncDeps, input: RunSyncInput, site: SiteRef, drives: ReadonlyArray<DriveSummary>): Promise<Result<SourceRun, StepError>> => {
  if (drives.length === 0) return failed('sync', 'no-library', `no library chosen for ${site.name}`);
  deps.logger.info('sync.started', { siteId: site.id, libraries: drives.length });
  const summary = await synced(
    input,
    async (files) =>
      deps.syncSite({
        site,
        drives,
        maxBytes: input.maxBytes,
        concurrency: input.concurrency,
        dryRun: input.dryRun,
        since: dayOf(input.since),
        ...files,
      }),
    { kind: 'site', source: site.name }
  );
  if (summary.ok) deps.prompt.show(deps.view.summary(site.name, summary.value.summary, input.dryRun));
  showRemark(deps, site.name, summary);
  return summary;
};

const syncTheMailbox = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<SourceRun, StepError>> => {
  deps.logger.info('mailbox.started', {});
  const summary = await synced(
    input,
    async (files) =>
      deps.syncMailbox({
        maxBytes: input.maxBytes,
        concurrency: input.concurrency,
        dryRun: input.dryRun,
        since: dayOf(input.since),
        ...files,
      }),
    { kind: 'mailbox', source: MAILBOX_NAME }
  );
  if (summary.ok) deps.prompt.show(deps.view.summary(MAILBOX_NAME, summary.value.summary, input.dryRun));
  showRemark(deps, MAILBOX_NAME, summary);
  return summary;
};

const syncThePeople = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<SourceRun, StepError>> => {
  deps.logger.info('people.started', {});
  const summary = await synced(input, async (files) => deps.syncPeople({ concurrency: input.concurrency, dryRun: input.dryRun, ...files }));
  if (summary.ok) deps.prompt.show(deps.view.summary(PEOPLE_NAME, summary.value.summary, input.dryRun));
  showRemark(deps, PEOPLE_NAME, summary);
  return summary;
};

// No later run asks for the people directory by itself, so a refusal says how to.
const PEOPLE_AGAIN = `${PEOPLE_NAME}: no update asks for it by itself. To ask again, run ${PEOPLE_COMMAND}.`;

const chosenPeople = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<SourceRun, StepError>> => {
  const summary = await syncThePeople(deps, input);
  if (!summary.ok && !stopsTheRun(summary.error)) deps.prompt.show(PEOPLE_AGAIN);
  return summary;
};

const syncTheCalendar = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<SourceRun, StepError>> => {
  deps.logger.info('calendar.started', {});
  const summary = await synced(
    input,
    async (files) =>
      deps.syncCalendar({
        concurrency: input.concurrency,
        dryRun: input.dryRun,
        since: dayOf(input.since),
        ...files,
      }),
    { kind: 'calendar', source: CALENDAR_NAME }
  );
  if (summary.ok) deps.prompt.show(deps.view.summary(CALENDAR_NAME, summary.value.summary, input.dryRun));
  showRemark(deps, CALENDAR_NAME, summary);
  return summary;
};

// The chats follow what an earlier run was told to follow, plus what this run names: every chat, or
// one more chat. An update names nothing, so it refreshes the chats already followed.
const syncTheChats = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<SourceRun, StepError>> => {
  deps.logger.info('chats.started', {});
  const follow = { ...(input.chats === true ? { all: true } : {}), ...(input.chat === undefined ? {} : { chat: input.chat }) };
  const summary = await synced(
    input,
    async (files) =>
      deps.syncChats({
        concurrency: input.concurrency,
        dryRun: input.dryRun,
        maxBytes: input.maxBytes,
        since: dayOf(input.since),
        ...follow,
        ...files,
      }),
    { kind: 'chats', source: CHATS_SOURCE.name }
  );
  if (summary.ok) deps.prompt.show(deps.view.summary(CHATS_SOURCE.name, summary.value.summary, input.dryRun));
  showRemark(deps, CHATS_SOURCE.name, summary);
  return summary;
};

// What the copy holds of a source. A record that the disk refuses is not one that is missing.
const recordOf = async <T>(ask: (refused: Refused) => Promise<T>): Promise<Result<T, StepError>> => {
  let refusal: StepError | undefined;
  const held = await ask((error) => {
    refusal = error;
  });
  return refusal === undefined ? ok(held) : err(refusal);
};

const refreshParts = async (
  deps: RunSyncDeps,
  copy: FirstCopy,
  holder: Omit<Holder, 'saved'>,
  ask: (refused: Refused) => Promise<ReadonlyArray<Part>>
): ReturnType<Item['step']> => {
  const saved = await recordOf(ask);
  return saved.ok ? refreshHolder(deps, copy, { ...holder, saved: async () => saved.value }) : saved;
};

const siteItem = (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy, source: ChosenSource): Item => {
  const site = siteOf(source);
  const holder = {
    source,
    list: async () => librariesFor(deps, site, [], false),
    sync: async (parts: ReadonlyArray<Part>) => syncOne(deps, input, site, parts),
  };
  const landed = async (): Promise<ReadonlyArray<string>> => idsOf((await deps.savedDrives(site)).filter((drive) => drive.queued !== true));
  return { source, step: async () => refreshParts(deps, copy, holder, async (refused) => deps.savedDrives(site, refused)), landed };
};

const teamItem = (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy, source: ChosenSource): Item => {
  const team = { id: source.id, name: source.name };
  const saved = async (refused?: Refused): Promise<ReadonlyArray<Part>> => deps.savedChannels(team, refused);
  const holder = { source, list: async () => channelsFor(deps, team, false), sync: async (parts: ReadonlyArray<Part>) => syncOneTeam(deps, input, team, parts) };
  return { source, step: async () => refreshParts(deps, copy, holder, saved), landed: async () => idsOf(await saved()) };
};

const refreshNotebook = async (deps: RunSyncDeps, input: RunSyncInput, source: SyncedSource): Promise<Result<SourceRun, StepError>> => {
  const held = await recordOf(async (refused) => deps.savedNotebook(source, refused));
  if (!held.ok) return held;
  const notebook = held.value;
  return notebook === undefined ? failed('savedNotebook', 'not-found', `no record of the notebook ${source.name}`) : syncTheNotebook(deps, input, notebook);
};

// The plan as Planner holds it now, read by id, so a title changed since the last run moves its files
// to the folder of the new title. A plan that will not read is synced as it was saved.
const refreshPlan = async (deps: RunSyncDeps, input: RunSyncInput, source: SyncedSource): Promise<Result<SourceRun, StepError>> => {
  const held = await recordOf(async (refused) => deps.savedPlan(source, refused));
  if (!held.ok) return held;
  const saved = held.value;
  if (saved === undefined) return failed('savedPlan', 'not-found', `no record of the plan ${source.name}`);
  const current = await deps.plans.plan(saved.id);
  if (!current.ok) deps.logger.warn('plan.unread', { plan: saved.id, cause: current.error.kind });
  return syncThePlan(deps, input, current.ok ? current.value : saved, saved.title);
};

// The sources that stand alone, refreshed once each when the knowledge base holds them at all, in
// this order and before the rest.
const STANDING: ReadonlyArray<{ readonly kind: SourceKind; readonly refresh: (deps: RunSyncDeps, input: RunSyncInput) => Promise<Result<SourceRun, StepError>> }> = [
  { kind: 'mailbox', refresh: syncTheMailbox },
  { kind: 'calendar', refresh: syncTheCalendar },
  { kind: 'people', refresh: syncThePeople },
  { kind: 'chats', refresh: syncTheChats },
];

// What `all` takes of them: not the people directory, which costs one call for each person.
const EVERYTHING: ReadonlyArray<SourceKind> = STANDING.map(({ kind }) => kind).filter((kind) => !isByOrderOnly(kind));

type HeldChosen = ChosenSource & { readonly gone?: true };

type Refresh = (deps: RunSyncDeps, input: RunSyncInput, source: HeldChosen) => Promise<Result<SourceRun, StepError>>;

// Every other source, kind by kind in this order. Sites and teams, which have parts, go their own way.
const EACH: ReadonlyArray<SourceKind> = ['site', 'group', 'todo', 'team', 'notebook', 'lists', 'plan'];

// A source as it was chosen: it is not in the copy yet, so nothing recorded it.
const FRESH: Readonly<Partial<Record<SourceKind, Refresh>>> = {
  group: (deps, input, source) => syncTheGroup(deps, input, { id: source.id, name: source.name, mail: '' }),
  todo: (deps, input, source) => syncTheTodoList(deps, input, { id: source.id, name: source.name }, source.gone),
  notebook: (deps, input, source) => syncTheNotebook(deps, input, notebookOf(source)),
  lists: (deps, input, source) => syncTheLists(deps, input, siteOf(source)),
  plan: (deps, input, source) => syncThePlan(deps, input, planOf(source)),
};

// A source as the copy holds it, rebuilt from what its own state recorded rather than listed again.
const HELD: Readonly<Partial<Record<SourceKind, Refresh>>> = {
  ...FRESH,
  notebook: (deps, input, source) => refreshNotebook(deps, input, { ...source, lastRun: '', fileCount: 0 }),
  plan: (deps, input, source) => refreshPlan(deps, input, { ...source, lastRun: '', fileCount: 0 }),
};

// A part of the lists that cannot be taken, as a source that fails: named, counted and passed over.
const refusedList = (id: string, name: string, error: Result<never, StepError>): Item => ({ source: { kind: 'todo', id, name }, step: async () => error });

type Holding = { readonly held: ReadonlyArray<HeldSource>; readonly refused: ReadonlyArray<Item> };

const allTodoLists = async (deps: RunSyncDeps, input: RunSyncInput): Promise<boolean> =>
  inScope(input.scope ?? {}, 'todo') && (input.every?.includes('todo') === true || (await deps.allTodoLists?.kept()) === true);

// To Do is listed again in each update that takes every list, so a list made since the set-up is one of
// them. A listing that fails leaves the lists of the store, which are still synced.
const withTodoLists = async (deps: RunSyncDeps, input: RunSyncInput, held: ReadonlyArray<SyncedSource>): Promise<Holding> => {
  if (!(await allTodoLists(deps, input))) return { held, refused: [] };
  const listed = await deps.todo.taskLists();
  if (!listed.ok) return { held, refused: [refusedList('todo-lists', CATEGORY_FOLDER.todo, refusedStep('listTaskLists', listed.error))] };
  const followed = followTodoLists(held, listed.value);
  // One whose name another list has is taken too: it gets a folder of its own.
  const second = followed.clashing.map(({ id, name }): HeldSource => ({ kind: 'todo', id, name, lastRun: '', fileCount: 0 }));
  return { held: [...followed.held, ...second], refused: [] };
};

// Said one time in each knowledge base that holds the directory, and not to a caller who left it out
// with `--only` or `--skip`. A dry run says it and keeps nothing.
const tellPeopleByOrder = async (deps: RunSyncDeps, input: RunSyncInput, known: ReadonlyArray<SyncedSource>): Promise<void> => {
  if (!known.some(({ kind }) => isByOrderOnly(kind) && inScope(input.scope ?? {}, kind) && !isTaken(input, kind))) return;
  if ((await deps.peopleByOrder?.kept()) === true) return;
  deps.prompt.show(deps.view.peopleByOrder());
  if (!input.dryRun) await deps.peopleByOrder?.keep();
};

// An update that names the people and cannot take them says why, and goes on with the rest.
const tellPeopleNotTaken = (deps: RunSyncDeps, input: RunSyncInput, known: ReadonlyArray<SyncedSource>): void => {
  if (input.people !== true) return;
  if (!inScope(input.scope ?? {}, 'people')) deps.prompt.show(deps.view.peopleNotTaken('left-out'));
  else if (!known.some(({ kind }) => kind === 'people')) deps.prompt.show(deps.view.peopleNotTaken('none-yet'));
};

const isTaken = (input: RunSyncInput, kind: SourceKind): boolean => isTakenByUpdate(input.scope ?? {}, kind, input.people === true ? ['people'] : []);

const chosenOf = (source: HeldSource): HeldChosen => ({
  kind: source.kind,
  id: source.id,
  name: source.name,
  ...(source.webUrl === undefined ? {} : { webUrl: source.webUrl }),
  ...(source.gone === undefined ? {} : { gone: source.gone }),
});

// The chats of the entry, beside those an earlier run was told to follow.
const following = (input: RunSyncInput, source: ChosenSource): RunSyncInput =>
  source.follow === undefined ? input : { ...input, chats: source.follow.all, chat: source.follow.chat };

const itemOf = (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy, source: HeldChosen, held: boolean): ReadonlyArray<Item> => {
  if (source.kind === 'site') return [siteItem(deps, input, copy, source)];
  if (source.kind === 'team') return [teamItem(deps, input, copy, source)];
  const standing = STANDING.find(({ kind }) => kind === source.kind);
  if (standing !== undefined) return [{ source, step: async () => standing.refresh(deps, following(input, source)) }];
  const refresh = (held ? HELD : FRESH)[source.kind];
  return refresh === undefined ? [] : [{ source, step: async () => refresh(deps, input, source) }];
};

// What the copy holds and what was chosen and is still missing, each source once. One without access is
// asked for once a day.
const updateItems = (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy, { held, refused }: Holding): ReadonlyArray<Item> => {
  const entries = copy.held().sources.filter((source) => isTaken(input, source.kind));
  const keys = new Set(held.map(sourceKey));
  const own = held.map((source) => ({ source: { ...chosenOf(source), ...entries.find((entry) => sourceKey(entry) === sourceKey(source)), name: source.name }, held: true }));
  const missing = entries.filter((entry) => !keys.has(sourceKey(entry)) && (isHolder(entry) || !isResting(entry, deps.today()))).map((source) => ({ source, held: false }));
  const ofKind = (kind: SourceKind): ReadonlyArray<Item> =>
    [...own, ...missing].filter((one) => one.source.kind === kind).flatMap((one) => itemOf(deps, input, copy, one.source, one.held));
  return [...STANDING.flatMap(({ kind }) => ofKind(kind)), ...refused, ...EACH.flatMap(ofKind)];
};

// A source of the copy whose record cannot be used is named as one that failed, in each run until it can be.
const unusableItem = ({ kind, folder, name, error }: UnusableSource): Item => ({ source: { kind, id: `folder:${folder}`, name }, step: async () => err(error) });

// A list of To Do, or a source chosen before, that the disk refuses says so by itself. One whose record was read is another
// source of the same name, and says nothing of this one.
const isRefusedTwice = ({ kind, name, error }: UnusableSource, source: ChosenSource): boolean =>
  error.cause !== 'damaged' && source.kind === kind && [safeSegment(source.name), disambiguateSegment(source.name, idHash(source.id))].some((own) => own === name);

const updateEverything = async (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy): Promise<RunOutcome> => {
  const unusable: UnusableSource[] = [];
  const known = await deps.listSyncedSources((one) => unusable.push(one));
  if (!known.ok) return known;
  await tellPeopleByOrder(deps, input, known.value);
  tellPeopleNotTaken(deps, input, known.value);
  const asked = await askAgain(deps, input, copy, new Set(known.value.map(sourceKey)));
  if (!asked.ok) return asked;
  const inside = known.value.filter((source) => isTaken(input, source.kind));
  // To Do still owes its list, or gives none to this person: it was asked above, on the days it is asked.
  const owed = copy.held().asked.some((one) => one.kind === 'todo');
  const holding: Holding = owed ? { held: inside, refused: [] } : await withTodoLists(deps, input, inside);
  const items = updateItems(deps, input, copy, holding);
  const read = new Set(known.value.map(sourceKey));
  const unread = items.filter(({ source }) => !read.has(sourceKey(source)));
  const beside = unusable.filter((one) => isTaken(input, one.kind) && !unread.some(({ source }) => isRefusedTwice(one, source))).map(unusableItem);
  return runInTurn(deps, copy, [...items, ...beside], false, asked.value.ran);
};

type AskedAgain = { readonly ran: ReadonlyArray<SourceRun> };

// The lists that were refused when they were chosen, read again. What they hold now joins the sources that
// are missing, except what the copy already has.
const askAgain = async (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy, held: ReadonlySet<string>): Promise<Result<AskedAgain, RunFailure>> => {
  const ran: SourceRun[] = [];
  const today = deps.today();
  const due = copy.held().asked.filter((asked) => inScope(input.scope ?? {}, asked.kind) && !isAtRest(asked, today));
  for (const asked of due) {
    const answered = await answer(deps, input, copy, asked, held);
    if (!answered.ok) return stoppedAfter(ran, answered.error);
    const { run, error } = answered.value;
    if (error !== undefined && stopsTheRun(error)) return stoppedAfter(ran, error);
    if (error !== undefined) show(deps, asked.name, error);
    if (run !== undefined) ran.push(run);
  }
  return ok({ ran });
};

type Answered = SettledRun & { readonly sources?: Sources; readonly alone?: boolean };

// One list read, and written down as the sources it holds.
const answer = async (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy, asked: Asked, held?: ReadonlySet<string>): Promise<Result<Answered, RunFailure>> => {
  // A list that lacked a part is read from Microsoft again, and not from what was stored.
  const refresh = input.refresh === true || asked.of?.some(isSiteListPart) === true;
  const asking: RunSyncInput = { ...input, ...NAMES_NOTHING, ...asked.ask, refresh };
  const [looking] = lookupsOf(asking);
  // The run that read the list first told how many sites were not found.
  const listSites: DriveReader['listSites'] = async (refused, notFound, leftOut) => deps.reader.listSites(refused, asked.of === undefined ? notFound : undefined, leftOut);
  const lookingWith = { ...deps, reader: { ...deps.reader, listSites } };
  const found = looking === undefined ? failed('readChosen', 'bad-choice', `nothing is asked for by ${asked.name}`) : await looking.lookup(lookingWith, asking);
  if (!found.ok) return refusedAsk(copy, asked, found.error, held === undefined);
  const refused = (found.value.refused ?? []).map(({ part, step, error }) => ({ part, step, status: { status: undefined, ...error }.status, message: error.message }));
  const of = refusedParts(asked, refused, deps.today());
  const sources = ofThese(joined(NOTHING, found.value), asked.of);
  const known = new Set([...(held ?? []), ...copy.held().sources.map(sourceKey)]);
  // What is chosen of a site or a team joins what the copy has of it, one time: a list that is read again for
  // what it lacked chooses nothing anew.
  const joins = (entry: ChosenSource): boolean => isHolder(entry) && asked.of === undefined;
  const fresh = entriesOf(sources, asking)
    .filter((entry) => joins(entry) || !known.has(sourceKey(entry)))
    .map((entry) => ({ ...entry, since: asked.since, ...(asked.open === true ? { open: true as const } : {}) }));
  const run = lostParts(asked, of, refused);
  const kept = await copy.change((now) => resolvedAsk(now, asked, fresh, of), run);
  return kept.ok ? ok({ sources, run }) : stoppedAfter(namingRun(run), kept.error);
};

// A name in the file was believed when it was chosen. An update lets it go when every list came without it,
// and counts the days when Microsoft answered no: the name can be behind that answer.
const isGone = (error: StepError): boolean => error.cause === 'bad-choice' && error.status === undefined;

const refusedAsk = async (copy: FirstCopy, asked: Asked, error: StepError, first: boolean): Promise<Result<Answered, RunFailure>> => {
  if (stopsTheRun(error)) {
    await copy.refuse(asked, error);
    return ok({ error });
  }
  // The run that named it puts the file back as it was, in one write: an earlier run may have chosen the same.
  if (first && isNoName(error)) return ok({ error });
  if (first || !isGone(error)) return copy.refuse(asked, error);
  const settled = await copy.refuse(asked, error);
  const dropped = await copy.change((now) => withoutAsked(now, asked));
  return dropped.ok || !settled.ok ? settled : stoppedAfter(namingRun(settled.value.run), dropped.error);
};

const siteFromOptions = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<SiteRef, StepError> | undefined> => {
  if (input.siteUrl !== undefined) return siteAt(deps, input.siteUrl);
  if (input.siteId === undefined) return undefined;
  const found = await deps.reader.siteById(input.siteId);
  return found.ok ? ok(found.value) : refusedStep('siteById', found.error);
};

// A group named outright is looked up in the listing rather than fetched by id: `listGroups` is one
// call and it is the same call that says whether the user belongs to it, which is what decides
// whether anything can be read at all.
const groupFromOptions = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<GroupSummary, StepError> | undefined> => {
  if (input.groupId === undefined) return undefined;
  const listed = await deps.groups.listGroups();
  if (!listed.ok) return refusedStep('listGroups', listed.error);
  const found = listed.value.find((group) => group.id === input.groupId || group.mail === input.groupId);
  return found === undefined ? failed('findGroup', 'bad-choice', `no group you belong to is ${input.groupId}`) : ok(found);
};

// A list named outright is looked up in the listing rather than fetched by id, the way a group is:
// one call answers both whether the list exists and what it is called, and a name is what a person
// has to hand where a Graph list id is thirty opaque characters.
const todoFromOptions = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<TodoList, StepError> | undefined> => {
  if (input.todoListId === undefined) return undefined;
  const listed = await deps.todo.taskLists();
  if (!listed.ok) return refusedStep('listTaskLists', listed.error);
  const found = listed.value.find((list) => list.id === input.todoListId || list.name === input.todoListId);
  return found === undefined ? failed('findTodoList', 'bad-choice', `no To Do list of yours is ${input.todoListId}`) : ok(found);
};

// A team named outright is looked up in the listing rather than fetched by id, the way a group and
// a list are: one call answers both whether the user is in it and what it is called.
const teamFromOptions = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<TeamSummary, StepError> | undefined> => {
  if (input.teamId === undefined) return undefined;
  const listed = await deps.teams.listTeams();
  if (!listed.ok) return refusedStep('listTeams', listed.error);
  const found = listed.value.find((team) => team.id === input.teamId || team.name === input.teamId);
  return found === undefined ? failed('findTeam', 'bad-choice', `no team you belong to is ${input.teamId}`) : ok(found);
};

// A name that is on none of the lists that came. With the refusal of a list that did not, when there was one:
// the name can be on that one.
const notListed = (step: string, message: string, refused: ReadonlyArray<DriveReaderError>): Result<never, StepError> => {
  const status = refused.map((error) => ({ status: undefined, ...error }).status).find((one) => one !== undefined);
  return err({ step, cause: 'bad-choice', message, ...(status === undefined ? {} : { status }) });
};

const FORBIDDEN = 403;

const isForbidden = (error: DriveReaderError): boolean => error.kind === 'permanent' && error.status === FORBIDDEN;

// A refusal that a later run may not meet, where a permanent one is an answer.
const isPassing = (error: DriveReaderError): boolean => error.kind === 'auth' || error.kind === 'throttled' || error.kind === 'transient';

// A notebook named outright is looked up among the notebooks of the sites the picker knows and
// the user's own, by name or by id.
const notebookFromOptions = async (deps: RunSyncDeps, input: RunSyncInput, { sites, short }: Listing): Promise<Result<Notebook, StepError> | undefined> => {
  if (input.notebookId === undefined) return undefined;
  const refused: DriveReaderError[] = short.map(({ error }) => error);
  const listed = await deps.notebooks.listNotebooks(sites, (_site, error) => refused.push(error));
  if (!listed.ok) return refusedStep('listNotebooks', listed.error);
  const found = listed.value.find((notebook) => notebook.id === input.notebookId || notebook.name === input.notebookId);
  if (found !== undefined) return ok(found);
  // Not among those that answered: it can be one of a site whose list passed for now.
  const passing = refused.find(isPassing);
  return passing === undefined ? notListed('findNotebook', `no notebook you can read is ${input.notebookId}`, refused) : refusedStep('listNotebooks', passing);
};

const syncTheNotebook = async (deps: RunSyncDeps, input: RunSyncInput, notebook: Notebook): Promise<Result<SourceRun, StepError>> => {
  deps.logger.info('notebook.started', { notebook: notebook.id });
  const summary = await synced(input, async (files) =>
    deps.syncNotebook({
      notebook,
      concurrency: input.concurrency,
      dryRun: input.dryRun,
      since: dayOf(input.since),
      ...files,
    })
  );
  if (summary.ok) deps.prompt.show(deps.view.summary(notebook.name, summary.value.summary, input.dryRun));
  showRemark(deps, notebook.name, summary);
  return summary;
};

const syncTheLists = async (deps: RunSyncDeps, input: RunSyncInput, site: SiteRef): Promise<Result<SourceRun, StepError>> => {
  deps.logger.info('lists.started', { site: site.id });
  const summary = await synced(input, async (files) => deps.syncLists({ site, concurrency: input.concurrency, dryRun: input.dryRun, ...files }));
  if (summary.ok) deps.prompt.show(deps.view.summary(summary.value.source, summary.value.summary, input.dryRun));
  showRemark(deps, site.name, summary);
  return summary;
};

const syncThePlan = async (deps: RunSyncDeps, input: RunSyncInput, plan: Plan, formerTitle?: string): Promise<Result<SourceRun, StepError>> => {
  deps.logger.info('plan.started', { plan: plan.id });
  const summary = await synced(
    input,
    async (files) =>
      deps.syncPlan({
        plan,
        concurrency: input.concurrency,
        dryRun: input.dryRun,
        formerTitle,
        ...files,
      }),
    { kind: 'plan', source: plan.title }
  );
  if (summary.ok) deps.prompt.show(deps.view.summary(plan.title, summary.value.summary, input.dryRun));
  showRemark(deps, plan.title, summary);
  return summary;
};

// A plan named outright is looked up among the plans listed, by title or by id, and failing that
// fetched by id: a plan of a group whose listing the library cannot answer is still readable once
// named, and its id is what a person has, off the address bar.
const planFromOptions = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<Plan, StepError> | undefined> => {
  if (input.planId === undefined) return undefined;
  const refused: DriveReaderError[] = [];
  const groups = await deps.groups.listGroups();
  if (!groups.ok) deps.logger.warn('groups.unlisted', { cause: groups.error.kind });
  if (!groups.ok) refused.push(groups.error);
  const listed = await deps.plans.listPlans(groups.ok ? groups.value : [], (_group, error) => refused.push(error));
  if (!listed.ok) return refusedStep('listPlans', listed.error);
  const found = listed.value.find((plan) => plan.id === input.planId || plan.title === input.planId);
  if (found !== undefined) return ok(found);
  const fetched = await deps.plans.plan(input.planId);
  if (fetched.ok) return ok(fetched.value);
  const passing = [...refused, fetched.error].find(isPassing);
  return passing === undefined
    ? notListed('findPlan', `no plan you can read is ${input.planId}`, [...refused, ...[fetched.error].filter(isForbidden)])
    : refusedStep('findPlan', passing);
};

// A site named for its lists is looked up among the sites the picker knows, by name or by id, or
// reached by its address the way a pasted one is.
const listsSiteFromOptions = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<SiteRef, StepError> | undefined> => {
  if (input.listsSite === undefined) return undefined;
  if (input.listsSite.startsWith('http')) return siteAt(deps, input.listsSite);
  const listing = await listedSites(deps, input, 'name');
  if (!listing.ok) return listing;
  const found = listing.value.sites.find((site) => site.id === input.listsSite || site.name === input.listsSite);
  if (found !== undefined) return ok(found);
  // Not on a list that lacks a part: it can be on that part.
  const refused = listing.value.short.map(({ error }) => error);
  const passing = refused.find(isPassing);
  return passing === undefined ? notListed('findListsSite', `no site you can read is ${input.listsSite}`, refused) : refusedStep('listSites', passing);
};

const siteAt = async (deps: RunSyncDeps, url: string): Promise<Result<SiteRef, StepError>> => {
  const found = await deps.reader.siteByUrl(url);
  return found.ok ? ok(found.value) : refusedStep('siteByUrl', found.error);
};

// What a choice came to. Sites and groups travel together because one picker offers both and one
// run can take either, and they are kept apart because syncing them is not the same call.
export type Sources = {
  readonly sites: ReadonlyArray<SiteRef>;
  readonly groups: ReadonlyArray<GroupSummary>;
  readonly todoLists: ReadonlyArray<TodoList>;
  readonly teams: ReadonlyArray<TeamSummary>;
  readonly notebooks: ReadonlyArray<Notebook>;
  // The sites whose lists were chosen, apart from the sites whose libraries were.
  readonly lists: ReadonlyArray<SiteRef>;
  readonly plans: ReadonlyArray<Plan>;
  // Which of the mailbox, the calendar, the people and the chats to take: each one its flag names, or
  // all but the people with `all` beside every numbered row.
  readonly standing: ReadonlyArray<SourceKind>;
};

// A group or a site whose own list was refused while the others answered.
type RefusedOne = { readonly part: Part; readonly step: string; readonly error: DriveReaderError };

type Looked = Partial<Sources> & { readonly refused?: ReadonlyArray<RefusedOne> };

type Chosen = Sources | 'update-all' | 'quit' | 'mailbox' | 'people' | 'calendar' | 'chats';

const NOTHING: Sources = { sites: [], groups: [], todoLists: [], teams: [], notebooks: [], lists: [], plans: [], standing: [] };

const oneSite = (found: Result<SiteRef, StepError>): Result<Chosen, StepError> => (found.ok ? ok({ ...NOTHING, sites: [found.value] }) : found);

// How many sources a choice came to, which is what decides whether a site is asked about its
// libraries and a team about its channels: one source is asked, more than one is taken whole.
const countOf = (sources: Sources): number =>
  sources.sites.length +
  sources.groups.length +
  sources.todoLists.length +
  sources.teams.length +
  sources.notebooks.length +
  sources.lists.length +
  sources.plans.length +
  sources.standing.length;

const resolve = async (deps: RunSyncDeps, choice: Selection, offered: Omit<Sources, 'standing'>): Promise<Result<Chosen, StepError>> => {
  // A letter is its own answer: quit, update, or one of the sources that stand alone.
  if (choice.kind !== 'rows' && choice.kind !== 'address') return ok(choice.kind);
  if (choice.kind === 'address') return oneSite(await siteAt(deps, choice.url));
  // Selecting by position rather than by index lookup: `parseSelection` has already refused any
  // number outside the list, so there is no missing-source case left to guard against here. The
  // groups are numbered after the sites, in the order the picker drew them.
  const sites = offered.sites.filter((_site, index) => choice.indices.includes(index));
  const groups = offered.groups.filter((_group, index) => choice.indices.includes(offered.sites.length + index));
  const todoLists = offered.todoLists.filter((_list, index) => choice.indices.includes(offered.sites.length + offered.groups.length + index));
  const teams = offered.teams.filter((_team, index) => choice.indices.includes(offered.sites.length + offered.groups.length + offered.todoLists.length + index));
  const before = offered.sites.length + offered.groups.length + offered.todoLists.length + offered.teams.length;
  const notebooks = offered.notebooks.filter((_notebook, index) => choice.indices.includes(before + index));
  const lists = offered.lists.filter((_site, index) => choice.indices.includes(before + offered.notebooks.length + index));
  const plans = offered.plans.filter((_plan, index) => choice.indices.includes(before + offered.notebooks.length + offered.lists.length + index));
  const chosen = { sites, groups, todoLists, teams, notebooks, lists, plans, standing: choice.everything === true ? EVERYTHING : [] };
  return countOf(chosen) === 0 ? failed('pickSite', 'bad-choice', 'choose at least one source') : ok(chosen);
};

// What the picker is drawn from, and what to do about it afterwards. A stored list is shown at once
// and refreshed only once the run is committed to work, where thirty seconds alongside a sync that
// takes minutes costs nothing; quitting leaves the stored list as it was rather than paying for a
// refresh nobody asked for. Nothing stored, or `--refresh`, means listing for real before drawing.
type Listing = { readonly sites: ReadonlyArray<SiteSummary>; readonly fromCache: boolean; readonly short: ReadonlyArray<RefusedOne> };

// What the list is read for: to choose from, to find a site by its name, or to take every site.
type Need = 'choice' | 'name' | 'whole';

// Whether a stored list can answer. Any will do to choose from. One known to lack a part cannot say that a
// name is not there, and only one known to be whole can say what every site is.
const canAnswer = (cached: SiteCache | undefined, need: Need): cached is SiteCache => {
  if (cached === undefined || need === 'choice') return cached !== undefined;
  return need === 'whole' ? cached.short?.length === 0 : (cached.short ?? []).length === 0;
};

const listedSites = async (deps: RunSyncDeps, input: RunSyncInput, need: Need): Promise<Result<Listing, StepError>> => {
  const cached = input.refresh === true ? undefined : await deps.cachedSites();
  if (canAnswer(cached, need)) return ok({ sites: cached.sites, fromCache: true, short: (cached.short ?? []).map((part) => ({ part, step: 'listSites', error: STORED_SHORT })) });
  const short: RefusedOne[] = [];
  const fresh = await deps.reader.listSites(
    (part, error) => short.push({ part, step: 'listSites', error }),
    (count) => deps.prompt.show(deps.view.sitesNotFound(count)),
    (left) => deps.prompt.show(deps.view.sitesLeftOut(left))
  );
  if (!fresh.ok) return refusedStep('listSites', fresh.error);
  await deps.rememberSites(
    fresh.value,
    short.map(({ part }) => part)
  );
  return ok({ sites: fresh.value, fromCache: false, short });
};

// A part that was missing when the list was stored: nothing is known of it now.
const STORED_SHORT: DriveReaderError = { kind: 'transient', message: 'missing from the stored list' };

// Listed again for next time, alongside the work rather than in front of it: the run starts the reading
// (`listingOnce` holds the answer) and calls this at its end. A listing that fails leaves the stored one
// alone: it is still the best answer available, and the run has already got what it came for. The next run
// takes this list as it is, so what it does not have is told by this one: first told, and then kept.
const keepNewList = async (deps: RunSyncDeps): Promise<void> => {
  const short: Part[] = [];
  const fresh = await deps.reader.listSites(
    (part) => short.push(part),
    (count) => deps.prompt.show(deps.view.sitesNotFound(count)),
    (left) => deps.prompt.show(deps.view.sitesLeftOut(left))
  );
  if (fresh.ok) await deps.rememberSites(fresh.value, short);
};

type Picked = { readonly chosen: Chosen; readonly fromCache: boolean; readonly short: ReadonlyArray<Short> };

// What is found through the list of sites, and so lacks what that list lacks.
const THROUGH_SITES: ReadonlyArray<WholeKind> = ['site', 'loop', 'lists', 'notebook'];

const chooseSite = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<Picked, StepError>> => {
  const listing = await listedSites(deps, input, 'choice');
  if (!listing.ok) return listing;
  const { fromCache } = listing.value;
  // Ordered once, here, because this same array is both what the picker draws and what a chosen
  // number indexes into. Sorting it anywhere else would let the two disagree, and a listing that
  // shows one source against a number while picking another is worse than an unsorted one.
  const sites = orderByKind(listing.value.sites);
  // A group that cannot be listed costs the group inboxes and not the run: the sites are still
  // there to choose from, and a picker that refused to draw because one listing failed would be
  // worse than one drawn short.
  const missing = listing.value.short.map(({ part }) => part);
  const short: Short[] = missing.length === 0 ? [] : THROUGH_SITES.map((kind) => ({ kind, of: missing }));
  const groups = await listedGroups(deps, short);
  const todoLists = await listedTodoLists(deps, short);
  const teams = await listedTeams(deps, short);
  const notebooks = await listedNotebooks(deps, listing.value.sites, short);
  const lists = sitesWithLists(sites);
  const plans = await listedPlans(deps, groups, short);
  const marks = await syncedMarks(deps);
  const rows = [
    ...annotate(sites, marks),
    ...annotate(groups.map(asChoosable), marks),
    ...annotate(todoLists.map(asChoosableList), marks),
    ...annotate(teams.map(asChoosableTeam), marks),
    ...annotate(notebooks.map(asChoosableNotebook), marks),
    ...annotate(lists.map(asChoosableLists), marks),
    ...annotate(plans.map(asChoosablePlan), marks),
  ];
  deps.prompt.show(
    deps.view.sitePicker(rows, {
      mailbox: standingRow(MAILBOX_ID, MAILBOX_NAME, marks),
      people: standingRow(PEOPLE_ID, PEOPLE_NAME, marks),
      calendar: standingRow(CALENDAR_ID, CALENDAR_NAME, marks),
      chats: standingRow(CHATS_SOURCE.id, CHATS_SOURCE.name, marks),
    })
  );
  if (short.length > 0) deps.prompt.show(deps.view.listsRefused(short.map(({ kind }) => sourceKindOf(kind))));
  const chosen = parseSelection(await deps.prompt.ask('Source:'), rows.length);
  if (!chosen.ok) return failed('pickSite', chosen.error.kind, chosen.error.message);
  const resolved = await resolve(deps, chosen.value, { sites, groups, todoLists, teams, notebooks, lists, plans });
  return resolved.ok ? ok({ chosen: resolved.value, fromCache, short }) : resolved;
};

// The one row a source that is the only one of its kind gets: marked if it has been synced, and
// there either way.
const standingRow = (id: string, name: string, marks: Readonly<Record<string, SyncedMark>>): PickerRow => annotate([{ id, name }], marks)[0] ?? { id, name, webUrl: '' };

// A group inbox has no address of its own, so it says what it is instead of being read off one.
const asChoosable = (group: GroupSummary): { id: string; name: string; kind: 'group' } => ({ id: group.id, name: group.name, kind: 'group' });

const listedGroups = async (deps: RunSyncDeps, short: Array<Short>): Promise<ReadonlyArray<GroupSummary>> => {
  const listed = await deps.groups.listGroups();
  if (listed.ok) return listed.value;
  deps.logger.warn('groups.unlisted', { cause: listed.error.kind });
  // The plans are found through the groups, so they are not all there either.
  short.push({ kind: 'group' }, { kind: 'plan' });
  return [];
};

// A To Do list has no address either, and it says so the same way a group inbox does.
const asChoosableList = (list: TodoList): { id: string; name: string; kind: 'todo' } => ({ id: list.id, name: list.name, kind: 'todo' });

// An account with To Do switched off costs the lists and not the run, exactly as a refused group
// listing does: the sites are still there to choose from.
const listedTodoLists = async (deps: RunSyncDeps, short: Array<Short>): Promise<ReadonlyArray<TodoList>> => {
  const listed = await deps.todo.taskLists();
  if (listed.ok) return listed.value;
  deps.logger.warn('todo.unlisted', { cause: listed.error.kind });
  short.push({ kind: 'todo' });
  return [];
};

const asChoosableTeam = (team: TeamSummary): { id: string; name: string; kind: 'team' } => ({ id: team.id, name: team.name, kind: 'team' });

const listedTeams = async (deps: RunSyncDeps, short: Array<Short>): Promise<ReadonlyArray<TeamSummary>> => {
  const listed = await deps.teams.listTeams();
  if (listed.ok) return listed.value;
  deps.logger.warn('teams.unlisted', { cause: listed.error.kind });
  short.push({ kind: 'team' });
  return [];
};

const asChoosableNotebook = (notebook: Notebook): { id: string; name: string; kind: 'notebook' } => ({ id: notebook.id, name: notebook.name, kind: 'notebook' });

const listedNotebooks = async (deps: RunSyncDeps, sites: ReadonlyArray<SiteSummary>, short: Array<Short>): Promise<ReadonlyArray<Notebook>> => {
  const of: Part[] = [];
  const listed = await deps.notebooks.listNotebooks(sites, (site) => of.push(partOf(site)));
  if (of.length > 0) short.push({ kind: 'notebook', of });
  if (listed.ok) return listed.value;
  deps.logger.warn('notebooks.unlisted', { cause: listed.error.kind });
  short.push({ kind: 'notebook' });
  return [];
};

// A site's lists are offered off the same listing as its libraries, without asking Graph which
// sites hold any: a site is a site. A Loop workspace and a OneDrive are SharePoint underneath too,
// but nobody keeps a tracker in either, so they are not offered twice.
const sitesWithLists = (sites: ReadonlyArray<SiteSummary>): ReadonlyArray<SiteSummary> => sites.filter((site) => kindOf(site) === 'site');

// Marked under the lists' own key, so a site synced for its libraries is not shown as synced for
// its lists too.
const asChoosableLists = (site: SiteSummary): { id: string; name: string; webUrl: string; kind: 'lists' } => ({
  id: sourceKey({ kind: 'lists', id: site.id }),
  name: site.name,
  webUrl: site.webUrl,
  kind: 'lists',
});

const asChoosablePlan = (plan: Plan): { id: string; name: string; kind: 'plan' } => ({ id: plan.id, name: plan.title, kind: 'plan' });

// The plans are found through the groups, so a group listing that failed already cost them; a
// plan listing that fails costs the plans and not the picker.
const listedPlans = async (deps: RunSyncDeps, groups: ReadonlyArray<GroupSummary>, short: Array<Short>): Promise<ReadonlyArray<Plan>> => {
  const of: Part[] = [];
  const listed = await deps.plans.listPlans(groups, (group) => of.push(partOf(group)));
  if (of.length > 0) short.push({ kind: 'plan', of });
  if (listed.ok) return listed.value;
  deps.logger.warn('plans.unlisted', { cause: listed.error.kind });
  short.push({ kind: 'plan' });
  return [];
};

// Each site is summarised as it lands, so a run over many of them reports along the way.
// `alone` decides whether a site is asked about its libraries and a team about its channels. What is
// chosen is written down before anything is read, and the question still to be answered with it.
const runMany = async (
  deps: RunSyncDeps,
  input: RunSyncInput,
  copy: FirstCopy,
  chosen: Sources,
  { asks, alone, before = [], lists = [] }: { readonly asks: boolean; readonly alone: boolean; readonly before?: ReadonlyArray<SourceRun>; readonly lists?: ReadonlyArray<Asked> }
): Promise<RunOutcome> => {
  const entries = entriesOf(chosen, input).map((entry) => withQuestion(entry, asks));
  // In one write, so a run that is killed has kept the whole choice or none of it.
  const kept = await copy.change((now) => entries.reduce(withSource, lists.reduce(withAsked, now)));
  return kept.ok
    ? runInTurn(
        deps,
        copy,
        entries.flatMap((entry) => chosenItem(deps, input, copy, entry, asks)),
        alone,
        before
      )
    : kept;
};

const isHolder = (source: ChosenSource): boolean => source.kind === 'site' || source.kind === 'team';

const withQuestion = (entry: ChosenSource, asks: boolean): ChosenSource => (asks && isHolder(entry) ? { ...entry, open: true } : entry);

const chosenItem = (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy, source: ChosenSource, asks: boolean): ReadonlyArray<Item> => {
  const [item] = itemOf(deps, input, copy, source, false);
  if (item === undefined) return [];
  if (source.kind === 'people') return [{ ...item, step: async () => chosenPeople(deps, input) }];
  if (source.kind === 'site') return [{ ...item, step: async () => siteWithLibraries(deps, input, copy, source, asks) }];
  return [source.kind === 'team' ? { ...item, step: async () => teamWithChannels(deps, input, copy, source, asks) } : item];
};

const siteWithLibraries = async (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy, source: ChosenSource, asks: boolean): Promise<Result<SourceRun, StepError>> => {
  const site = siteOf(source);
  const drives = await keptParts(copy, source, await librariesFor(deps, site, input.driveIds, asks));
  return drives.ok ? syncOne(deps, input, site, drives.value) : drives;
};

const teamWithChannels = async (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy, source: ChosenSource, asks: boolean): Promise<Result<SourceRun, StepError>> => {
  const team = { id: source.id, name: source.name };
  const channels = await keptParts(copy, source, await channelsFor(deps, team, asks));
  return channels.ok ? syncOneTeam(deps, input, team, channels.value) : channels;
};

const syncTheGroup = async (deps: RunSyncDeps, input: RunSyncInput, group: GroupSummary): Promise<Result<SourceRun, StepError>> => {
  deps.logger.info('group.started', { group: group.id });
  const groupLabel = sourceLabel({ name: group.name, kind: 'group' });
  const summary = await synced(
    input,
    async (files) =>
      deps.syncGroup({
        group,
        maxBytes: input.maxBytes,
        dryRun: input.dryRun,
        concurrency: input.concurrency,
        since: dayOf(input.since),
        ...files,
      }),
    { kind: 'group', source: groupLabel }
  );
  if (summary.ok) deps.prompt.show(deps.view.summary(groupLabel, summary.value.summary, input.dryRun));
  showRemark(deps, groupLabel, summary);
  return summary;
};

const syncTheTodoList = async (deps: RunSyncDeps, input: RunSyncInput, list: TodoList, gone?: boolean): Promise<Result<SourceRun, StepError>> => {
  deps.logger.info('todo.started', { list: list.id });
  const summary = await synced(input, async (files) =>
    deps.syncTodo({
      list,
      gone,
      dryRun: input.dryRun,
      concurrency: input.concurrency,
      ...files,
    })
  );
  if (summary.ok) deps.prompt.show(deps.view.summary(list.name, summary.value.summary, input.dryRun));
  showRemark(deps, list.name, summary);
  return summary;
};

const keepAllTodoLists = async (deps: RunSyncDeps, input: RunSyncInput): Promise<void> => {
  if (!input.dryRun) await deps.allTodoLists?.keep();
};

const syncChosen = async (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy, chosen: Exclude<Chosen, 'quit'>, short: ReadonlyArray<Short>): Promise<RunOutcome> => {
  if (chosen === 'update-all') return updateEverything(deps, input, copy);
  // The picker offers the chats as one row, which is every chat.
  const every = { ...input, chats: true };
  if (typeof chosen === 'string') return runMany(deps, every, copy, { ...NOTHING, standing: [chosen] }, { asks: false, alone: true });
  const one = countOf(chosen) === 1;
  if (chosen.standing.length === 0) return runMany(deps, every, copy, chosen, { asks: one, alone: one });
  // `all` is the one answer that takes the standing sources beside the numbered rows, and every source of
  // a kind whose list was refused.
  await keepAllTodoLists(deps, input);
  return runMany(deps, every, copy, chosen, { asks: false, alone: false, lists: mergedShort(short).map(askedOfShort) });
};

// What a run left behind, across every source it touched: the two numbers a reader wants before
// deciding whether to open the report at all.
const leftBehind = (ran: ReadonlyArray<SourceRun>): { readonly skipped: number; readonly failed: number } =>
  ran.reduce((carried, run) => ({ skipped: carried.skipped + run.summary.skipped, failed: carried.failed + run.summary.failed }), { skipped: 0, failed: 0 });

// A notebook is found through the sites, so naming one costs the site listing the picker would
// have paid for anyway, drawn from the stored list where there is one.
const namedNotebook = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<Notebook, StepError> | undefined> => {
  if (input.notebookId === undefined) return undefined;
  const listing = await listedSites(deps, input, 'name');
  if (!listing.ok) return listing;
  return notebookFromOptions(deps, input, listing.value);
};

// What looking up sources the command line names came to: nothing named, a refusal, or the part of
// the run they add.
type Found = Result<Looked, StepError>;

const part = <T>(found: Result<T, StepError> | undefined, into: (value: T) => Partial<Sources>): Found | undefined => {
  if (found === undefined) return undefined;
  return found.ok ? ok(into(found.value)) : found;
};

// A listing asked for by name is a listing the run needs: one that fails stops the run, where the
// picker would draw without it.
const listedOrStop = <T>(listed: Result<T, DriveReaderError>, step: string, into: (value: T) => Partial<Sources>): Found =>
  listed.ok ? ok(into(listed.value)) : refusedStep(step, listed.error);

const namedStanding = (input: RunSyncInput): ReadonlyArray<SourceKind> => {
  const chats = input.chats === true || input.chat !== undefined;
  const asked: Readonly<Record<string, boolean | undefined>> = { mailbox: input.mailbox, calendar: input.calendar, people: input.people, chats };
  return STANDING.map(({ kind }) => kind).filter((kind) => asked[kind] === true);
};

// Every site of one kind, off the same listing the picker draws: a Loop workspace and a OneDrive are
// sites underneath, and only their address says which they are.
const sitesOfKind = async (deps: RunSyncDeps, input: RunSyncInput, kind: AddressKind, into: (sites: ReadonlyArray<SiteSummary>) => Partial<Sources>): Promise<Found> => {
  const listing = await listedSites(deps, input, 'whole');
  if (!listing.ok) return listing;
  const found = into(listing.value.sites.filter((site) => kindOf(site) === kind));
  return withRefused(ok(found), listing.value.short, 'listSites');
};

const wholeSites = async (deps: RunSyncDeps, input: RunSyncInput, kind: AddressKind): Promise<Found> => {
  return sitesOfKind(deps, input, kind, (sites) => ({ sites }));
};

// The lists of every SharePoint site the picker offers lists for: no Loop workspace, no OneDrive.
const wholeLists = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Found> => {
  return sitesOfKind(deps, input, 'site', (lists) => ({ lists }));
};

// The groups or sites that refused, carried beside what the others gave; a sign-in that ended is no such
// refusal.
const withRefused = (found: Found, refused: ReadonlyArray<RefusedOne>, step: string): Found => {
  const signedOut = refused.find(({ error }) => error.kind === 'auth');
  if (signedOut !== undefined) return refusedStep(step, signedOut.error);
  return found.ok ? ok({ ...found.value, refused }) : found;
};

const wholeNotebooks = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Found> => {
  const listing = await listedSites(deps, input, 'whole');
  if (!listing.ok) return listing;
  const refused: RefusedOne[] = [...listing.value.short];
  const listed = await deps.notebooks.listNotebooks(listing.value.sites, (site, error) => refused.push({ part: partOf(site), step: 'listNotebooks', error }));
  return withRefused(
    listedOrStop(listed, 'listNotebooks', (notebooks) => ({ notebooks })),
    refused,
    'listNotebooks'
  );
};

const wholePlans = async (deps: RunSyncDeps): Promise<Found> => {
  const groups = await deps.groups.listGroups();
  if (!groups.ok) return refusedStep('listGroups', groups.error);
  const refused: RefusedOne[] = [];
  const listed = await deps.plans.listPlans(groups.value, (group, error) => refused.push({ part: partOf(group), step: 'listPlans', error }));
  return withRefused(
    listedOrStop(listed, 'listPlans', (plans) => ({ plans })),
    refused,
    'listPlans'
  );
};

type Lookup = (deps: RunSyncDeps, input: RunSyncInput) => Promise<Found | undefined>;

// What each kind taken whole comes to: every one its listing holds.
const WHOLE: Readonly<Record<WholeKind, Lookup>> = {
  site: async (deps, input) => wholeSites(deps, input, 'site'),
  loop: async (deps, input) => wholeSites(deps, input, 'loop'),
  team: async (deps) => listedOrStop(await deps.teams.listTeams(), 'listTeams', (teams) => ({ teams })),
  group: async (deps) => listedOrStop(await deps.groups.listGroups(), 'listGroups', (groups) => ({ groups })),
  todo: async (deps) => listedOrStop(await deps.todo.taskLists(), 'listTaskLists', (todoLists) => ({ todoLists })),
  notebook: wholeNotebooks,
  lists: wholeLists,
  plan: async (deps) => wholePlans(deps),
};

// One thing the command line asks for that a list must answer: how it is written down until then, and how
// it is looked up.
type Looking = { readonly asked: Asked; readonly lookup: (deps: RunSyncDeps, input: RunSyncInput) => Promise<Found> };

const NO_SUCH: Found = err({ step: 'readChosen', cause: 'bad-choice', message: 'nothing is asked for' });

const named = (kind: SourceKind, ask: Asked['ask'], name: string | undefined, lookup: Lookup): ReadonlyArray<Looking> =>
  name === undefined ? [] : [{ asked: { kind, name, ask }, lookup: async (deps, input) => (await lookup(deps, input)) ?? NO_SUCH }];

const siteAsk = (input: RunSyncInput): Asked['ask'] => ({
  ...(input.siteUrl === undefined ? { siteId: input.siteId ?? '' } : { siteUrl: input.siteUrl }),
  ...(input.driveIds.length === 0 ? {} : { driveIds: input.driveIds }),
});

const text = (value: string | undefined): string => value ?? '';

// Everything the command line names that has to be looked up, one by one and then by kind.
const lookupsOf = (input: RunSyncInput): ReadonlyArray<Looking> => [
  ...named('site', siteAsk(input), input.siteUrl ?? input.siteId, async (deps, asked) => part(await siteFromOptions(deps, asked), (site) => ({ sites: [site] }))),
  ...named('group', { groupId: text(input.groupId) }, input.groupId, async (deps, asked) => part(await groupFromOptions(deps, asked), (group) => ({ groups: [group] }))),
  ...named('todo', { todoListId: text(input.todoListId) }, input.todoListId, async (deps, asked) => part(await todoFromOptions(deps, asked), (list) => ({ todoLists: [list] }))),
  ...named('team', { teamId: text(input.teamId) }, input.teamId, async (deps, asked) => part(await teamFromOptions(deps, asked), (team) => ({ teams: [team] }))),
  ...named('notebook', { notebookId: text(input.notebookId) }, input.notebookId, async (deps, asked) =>
    part(await namedNotebook(deps, asked), (notebook) => ({ notebooks: [notebook] }))
  ),
  ...named('lists', { listsSite: text(input.listsSite) }, input.listsSite, async (deps, asked) => part(await listsSiteFromOptions(deps, asked), (site) => ({ lists: [site] }))),
  ...named('plan', { planId: text(input.planId) }, input.planId, async (deps, asked) => part(await planFromOptions(deps, asked), (plan) => ({ plans: [plan] }))),
  ...named('site', { onedrive: true }, input.onedrive === true ? 'your OneDrive' : undefined, async (deps, asked) => wholeSites(deps, asked, 'onedrive')),
  ...(input.every ?? []).flatMap((kind) => named(sourceKindOf(kind), { every: [kind] }, EVERY[kind], WHOLE[kind])),
];

// A source named twice, by its own flag and again by its kind taken whole, runs once.
const unique = <T extends { readonly id: string }>(items: ReadonlyArray<T>): ReadonlyArray<T> =>
  items.filter((item, index) => items.findIndex((other) => other.id === item.id) === index);

const joined = (left: Sources, right: Partial<Sources>): Sources => {
  const added = { ...NOTHING, ...right };
  return {
    sites: orderByKind(unique([...left.sites, ...added.sites])),
    groups: unique([...left.groups, ...added.groups]),
    todoLists: unique([...left.todoLists, ...added.todoLists]),
    teams: unique([...left.teams, ...added.teams]),
    notebooks: unique([...left.notebooks, ...added.notebooks]),
    lists: unique([...left.lists, ...added.lists]),
    plans: unique([...left.plans, ...added.plans]),
    standing: [...left.standing, ...added.standing],
  };
};

// A name nobody answers to: a typing error, which is said and not kept. A 403 is an answer about a source
// that is there.
const isNoName = (error: StepError): boolean => error.cause === 'bad-choice' || (error.cause === 'permanent' && error.status !== 403 && NAMED_LOOKUPS.has(error.step));

const NAMED_LOOKUPS = new Set(['siteById', 'siteByUrl']);

type Gathered = { readonly sources: Sources; readonly ran: ReadonlyArray<SourceRun>; readonly errors: ReadonlyArray<StepError> };

// Every list the command line needs, read before any source runs. One that is refused costs its own
// sources; a name nobody answers to stops the run before it copies anything.
const gathered = async (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy, lookings: ReadonlyArray<Looking>): Promise<Result<Gathered, StepError>> => {
  let sources = NOTHING;
  const ran: SourceRun[] = [];
  const errors: StepError[] = [];
  for (const { asked } of lookings) {
    const answered = await answer(deps, input, copy, asked);
    if (!answered.ok) return answered;
    const { error, run, sources: found } = answered.value;
    if (error !== undefined && (stopsTheRun(error) || isNoName(error))) return err(error);
    if (error !== undefined) errors.push(error);
    if (run !== undefined) ran.push(run);
    sources = joined(sources, found ?? NOTHING);
  }
  return ok({ sources, ran, errors });
};

// The lists that were refused, each said on the screen before the sources that can be copied.
const showRefused = (deps: RunSyncDeps, lookings: ReadonlyArray<Looking>, ran: ReadonlyArray<SourceRun>): void => {
  const keys = new Set(lookings.map(({ asked }) => askedKey(asked)));
  for (const run of ran.filter((one) => keys.has(one.id))) run.notes.failed.forEach((note) => deps.prompt.show(`${run.source}: ${note.reason}`));
};

// A site named by itself, with no library named, is asked which libraries to take, when somebody is there to answer.
const asksLibraries = (input: RunSyncInput, looked: ReadonlyArray<Looking>, standing: ReadonlyArray<unknown>): boolean =>
  input.assumeYes !== true && looked.length === 1 && standing.length === 0 && (input.siteId !== undefined || input.siteUrl !== undefined) && input.driveIds.length === 0;

// Only a site named by itself is asked which libraries to take. A team named on the command line is
// a team meant for a script, and a kind taken whole is taken whole, so neither asks.
// All that is named is written down first, so a run that stops anywhere is finished by the next update.
const namedRun = async (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy): Promise<RunOutcome | undefined> => {
  const looked = lookupsOf(input);
  const standing = namedStanding(input);
  if (looked.length === 0 && standing.length === 0) return undefined;
  const asks = asksLibraries(input, looked, standing);
  const lookings = asks ? looked.map((one) => ({ ...one, asked: { ...one.asked, open: true as const } })) : looked;
  const before = copy.held();
  const alone = { ...NOTHING, standing };
  const kept = await copy.change((now) => entriesOf(alone, input).reduce(withSource, lookings.map(({ asked }) => asked).reduce(withAsked, now)));
  if (!kept.ok) return kept;
  const found = await gathered(deps, input, copy, lookings);
  if (!found.ok) return isNoName(found.error) ? undone(copy, before, found.error) : found;
  const { ran, errors } = found.value;
  const sources = joined(found.value.sources, { standing });
  const one = countOf(sources) + errors.length === 1;
  const [only] = errors;
  if (one && only !== undefined) return err(only);
  showRefused(deps, lookings, ran);
  return runMany(deps, input, copy, sources, { asks, alone: one, before: ran });
};

const undone = async (copy: FirstCopy, before: ChosenFile, error: StepError): Promise<RunOutcome> => {
  const kept = await copy.change(() => before);
  return kept.ok ? err(error) : kept;
};

// What a run that quit at the picker answers with: it did nothing, so it says nothing.
const QUIT: ReadonlyArray<SourceRun> = [];

const pickAndSync = async (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy): Promise<RunOutcome> => {
  const picked = await chooseSite(deps, input);
  if (!picked.ok) return picked;
  const { chosen, fromCache, short } = picked.value;
  // Quitting asks for nothing, so it pays for nothing: the stored list stands until a run that
  // actually works, where the listing rides alongside a sync that takes far longer than it does.
  if (chosen === 'quit') return ok(QUIT);
  const since = input.since === undefined ? await askSince(deps, input) : ok(input.since);
  if (!since.ok) return since;
  const refreshing = fromCache ? deps.reader.listSites() : undefined;
  const chosenSummaries = await syncChosen(deps, { ...input, since: since.value }, copy, chosen, short);
  await refreshing;
  if (fromCache) await keepNewList(deps);
  return chosenSummaries;
};

// `update` first, then the sources the command line names, then the picker.
const chooseAndSync = async (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy): Promise<RunOutcome> => {
  if (input.command === 'update') return updateEverything(deps, input, copy);
  return (await namedRun(deps, input, copy)) ?? pickAndSync(deps, input, copy);
};

// `--since` first, kept for the runs after it unless this is a dry run, which keeps nothing; then
// whatever an earlier run kept. Neither leaves the reach undefined: the picker answers that by
// asking, and every other way of running with everything, since `update` runs unattended and a
// source named on the command line is named for a script.
// A count of days is kept as the count and handed on as the day it comes to today.
const knownSince = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<string | undefined, StepError>> => {
  const named = input.sinceDays === undefined ? input.since : { days: input.sinceDays };
  if (named === undefined) return keptStart(deps);
  if (!input.dryRun) await deps.rememberSince(named);
  return ok(startDay(named, deps.today()));
};

const keptStart = async (deps: RunSyncDeps): Promise<Result<string | undefined, StepError>> => {
  const kept = await deps.storedSince();
  if (!kept.ok) return kept;
  return ok(kept.value === undefined ? undefined : startDay(kept.value, deps.today()));
};

// Asked once a source is chosen, so a run that quits at the picker asks and keeps nothing. An answer
// that is not a reach is asked again; nothing at all stops the run, the way the picker refuses it.
const askSince = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<string, StepError>> => {
  deps.prompt.show(deps.view.sinceQuestion());
  for (;;) {
    const answer = await deps.prompt.ask(`Since (${REACH_SHAPE}):`);
    if (answer === '') return failed('pickSince', 'bad-choice', `answer with ${REACH_SHAPE}`);
    const reach = parseReach(answer);
    if (reach.ok) {
      if (!input.dryRun) await deps.rememberSince(reach.value);
      return ok(startDay(reach.value, deps.today()));
    }
    deps.prompt.show(deps.view.sinceRefused(answer));
  }
};

// The list of the sites costs tens of seconds, and several kinds are found through it: one run reads it from
// Microsoft one time, and what it lacked is told each time. What was left out is told one time for each place:
// the ids are kept with the list. `--refresh` tells all of it again.
const listingOnce = (given: RunSyncDeps, isRefresh: boolean): RunSyncDeps => {
  const { reader } = given;
  let asked: Promise<{ readonly listed: Awaited<ReturnType<DriveReader['listSites']>>; readonly short: ReadonlyArray<RefusedOne> }> | undefined;
  let unfound = 0;
  let left: SitesLeftOut = NOTHING_LEFT_OUT;
  let told: ToldLeftOut | undefined;
  const ask = async (): Promise<{ readonly listed: Awaited<ReturnType<DriveReader['listSites']>>; readonly short: ReadonlyArray<RefusedOne> }> => {
    const short: RefusedOne[] = [];
    const listed = await reader.listSites(
      (part, error) => short.push({ part, step: 'listSites', error }),
      (count) => {
        unfound = count;
      },
      (all) => {
        left = all;
      }
    );
    const stored = await given.cachedSites();
    told = toldAfter(left, short.length === 0 ? undefined : stored?.told);
    if (!isRefresh) left = untold(left, stored?.told);
    return { listed, short };
  };
  const listSites: DriveReader['listSites'] = async (refused, notFound, leftOut) => {
    asked ??= ask();
    const { listed, short } = await asked;
    // Both are told one time in a run, whatever is found through the list, to the first who can show them.
    if (unfound > 0 && notFound !== undefined) {
      notFound(unfound);
      unfound = 0;
    }
    if (!isNothing(left) && leftOut !== undefined) {
      leftOut(left);
      left = NOTHING_LEFT_OUT;
    }
    for (const { part, error } of short) refused?.(part, error);
    return listed;
  };
  return { ...given, reader: { ...reader, listSites }, rememberSites: async (sites, short) => given.rememberSites(sites, short, told) };
};

const openCopy = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<FirstCopy, StepError>> =>
  deps.chosen === undefined ? ok(NO_FIRST_COPY) : openFirstCopy(deps.chosen, deps.today(), input.dryRun, input.recordProblems);

type Settings = { readonly since: string | undefined; readonly copy: FirstCopy };

const settingsOf = async (deps: RunSyncDeps, input: RunSyncInput): Promise<Result<Settings, StepError>> => {
  const known = await knownSince(deps, input);
  if (!known.ok) return known;
  if (input.every?.includes('todo') === true) await keepAllTodoLists(deps, input);
  const copy = await openCopy(deps, input);
  return copy.ok ? ok({ since: known.value, copy: copy.value }) : copy;
};

// What was chosen and is still not there, said at the end of each run until it is, and counted as failed,
// so the exit code says it too. A dry run read nothing, so it says nothing of it.
const withMissing = (deps: RunSyncDeps, input: RunSyncInput, copy: FirstCopy, outcome: RunOutcome): RunOutcome => {
  if (input.dryRun || (outcome.ok && outcome.value === QUIT)) return outcome;
  const missing = copy.missing();
  if (missing.length > 0) deps.prompt.show(deps.view.notComplete(missing));
  return outcome.ok ? ok(copy.named(outcome.value)) : err({ ...outcome.error, ran: copy.named(outcome.error.ran ?? []) });
};

// Every way of choosing sources funnels through here, so the report is written once at the end of a
// run however the run was asked for, rather than once per branch.
export const createRunSync =
  (given: RunSyncDeps): RunSync =>
  async (input) => {
    const deps = listingOnce(given, input.refresh === true);
    const settings = await settingsOf(deps, input);
    const summaries: RunOutcome = settings.ok
      ? withMissing(deps, input, settings.value.copy, await chooseAndSync(deps, { ...input, since: settings.value.since }, settings.value.copy))
      : settings;
    // A stopped run still reports: the sources it got through wrote their documents, and the file
    // says where it stopped so a short report is not read as a complete one.
    const ran = reportedOf(summaries);
    const stopped = summaries.ok ? undefined : `${summaries.error.step}: ${summaries.error.message}`;
    const path = await deps.writeGlobalReport({ ran, dryRun: input.dryRun, stopped });
    const left = leftBehind(ran);
    if (path !== undefined && left.skipped + left.failed > 0) deps.prompt.show(deps.view.reportPointer(left, path));
    return summaries;
  };
