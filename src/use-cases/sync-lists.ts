import type { Change } from '../domain/change-row.ts';
import { removedChange, writtenChange } from '../domain/item-change.ts';
import type { ItemOf } from '../domain/item-change.ts';
import { newestOf, renderListDocument } from '../domain/list-document.ts';
import { LISTS_STATE_VERSION, emptyListsState, goneLists, listFileFor, listsRootName, parseListsState, serializeListsState, withList, withoutList } from '../domain/lists-state.ts';
import type { ListRecord, ListsState } from '../domain/lists-state.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import { isPeopleList, isShownColumn, listFingerprint } from '../domain/sharepoint-list.ts';
import type { ListColumn, ListItem, SharePointList } from '../domain/sharepoint-list.ts';
import { sourceKey, sourceLabel } from '../domain/sync-state.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { Clock } from './ports/clock.ts';
import type { Files } from './ports/files.ts';
import type { ListReader } from './ports/list-reader.ts';
import type { Logger } from './ports/logger.ts';
import type { Progress } from './ports/progress.ts';
import { refusedStep } from './refused-step.ts';
import type { StepError } from './ports/step-error.ts';
import type { RunNotes, RunSummary, SourceRun } from './sync-site.ts';
import { writeReport } from './sync-site.ts';
import { clearAttempt, gaveUpNotes, givenUpNotes, heldAttempts, isGivenUp, isLeftAlone, nextAttempt, recordAttempt, triedReads } from '../domain/retry-ledger.ts';
import { dayOfRun } from '../domain/retry-policy.ts';
import { withGaveUp } from '../domain/report.ts';
import { letGo, setAside } from './put-aside.ts';
import type { SetAside, WriteDown } from './put-aside.ts';
import { recordAll } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';
import { stampIds } from './stamp-ids.ts';

export const LISTS_STATE_FILE = '.sync-state.json';

export type SyncListsDeps = {
  readonly reader: ListReader;
  readonly files: Files;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly progress: Progress;
  readonly kbRoot: string;
  // How long a path may be as ask-marcel-office-sync writes it: Windows' limit less what stands in front of the
  // knowledge base on disk. Absent, names are not cut for length.
  readonly pathBudget?: number;
  // Where the files this sync lets go that would not move under the archive are written down, so a
  // later run moves them. Absent, such a file is only logged.
  readonly writeDown?: WriteDown;
  readonly lastRun?: string;
};

// `recordChanges` takes the rows of the lists, before each save of the state; absent, no row is kept.
export type SyncListsInput = RunFiles & {
  readonly site: { readonly id: string; readonly name: string };
  readonly dryRun: boolean;
  readonly concurrency: number;
};

export type SyncLists = (input: SyncListsInput) => Promise<Result<SourceRun, StepError>>;

const EMPTY: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

const failed = (step: string, cause: string, message: string): Result<never, StepError> => ({ ok: false, error: { step, cause, message } });

type Roots = { readonly root: string };

// The run is keyed and named as a site's lists rather than as the site, so the picker's marks and
// the global report tell it from the same site's libraries.
const runOf = (site: SyncListsInput['site'], summary: RunSummary, notes: RunNotes): SourceRun => ({
  id: sourceKey({ kind: 'lists', id: site.id }),
  kind: 'lists',
  source: sourceLabel({ kind: 'lists', name: site.name }),
  summary,
  notes,
});

const rootsOf = (deps: SyncListsDeps, site: SyncListsInput['site']): Roots => ({
  root: `${deps.kbRoot}/${listsRootName(site.name)}`,
});

// No state file is the first run; one that will not parse, as JSON or as a state, is started over
// with a warning, since the run then rewrites every table and a person should know why.
const loadState = async (deps: SyncListsDeps, roots: Roots, site: SyncListsInput['site']): Promise<ListsState> => {
  const text = await deps.files.readText(`${roots.root}/${LISTS_STATE_FILE}`);
  if (!text.ok) return emptyListsState(site.id, site.name);
  const parsed = parseJson(text.value);
  const state = parsed.ok ? parseListsState(parsed.value) : parsed;
  if (state.ok) return state.value;
  deps.logger.warn('lists-state.unreadable', { site: site.id, cause: state.error.message });
  return emptyListsState(site.id, site.name);
};

// A list read whole: its columns and every row, with the fingerprint that says whether the table on
// disk is behind. Either read failing costs the list and not the run.
type Table = { readonly columns: ReadonlyArray<ListColumn>; readonly rows: ReadonlyArray<ListItem>; readonly fingerprint: string };

type TableRead = { readonly list: SharePointList; readonly table: Table; readonly failed?: undefined };

type Read = TableRead | { readonly list: SharePointList; readonly table?: undefined; readonly failed: string };

const hasTable = (read: Read): read is TableRead => read.table !== undefined;

const readOne = async (deps: SyncListsDeps, siteId: string, list: SharePointList): Promise<Read> => {
  const columns = await deps.reader.columns(siteId, list.id);
  if (!columns.ok) return { list, failed: columns.error.message };
  const rows = await deps.reader.rows(siteId, list.id);
  if (!rows.ok) return { list, failed: rows.error.message };
  const shown = columns.value.filter(isShownColumn).map((column) => column.name);
  return { list, table: { columns: columns.value, rows: rows.value, fingerprint: listFingerprint(shown, rows.value) } };
};

type Done = { readonly apply: (state: ListsState) => ListsState; readonly counted: Partial<RunSummary>; readonly notes: Partial<RunNotes>; readonly rows?: ReadonlyArray<Change> };

// A table this run lets go goes under the archive; the place it went is what its row names.
const moveAside = async (deps: SyncListsDeps, output: string, what: string): Promise<SetAside> => {
  const aside = await setAside(deps, [output]);
  await letGo(deps, aside);
  for (const missed of aside.failed) deps.logger.warn(`${what}.failed`, { path: missed.path, cause: missed.error.kind });
  return aside;
};

const NOTHING_ASIDE: SetAside = { moved: [], failed: [] };

const itemOf = (deps: SyncListsDeps, input: SyncListsInput, id: string): ItemOf => ({
  sourceKind: 'lists',
  source: sourceLabel({ kind: 'lists', name: input.site.name }),
  key: id,
  kbRoot: deps.kbRoot,
});

// The version of a table is the fingerprint of its rows and columns; the time of its change is that
// of its newest row, as the table says.
const rowOf = (deps: SyncListsDeps, input: SyncListsInput, read: TableRead, file: string, before: ListRecord | undefined, aside: SetAside): ReadonlyArray<Change> => {
  const newest = newestOf(read.table.rows);
  const row = writtenChange({
    item: itemOf(deps, input, read.list.id),
    before: before === undefined ? undefined : { file: before.file, version: before.fingerprint },
    after: { file, version: read.table.fingerprint },
    ...(newest === undefined ? {} : { when: newest }),
    archived: aside.moved[0]?.to,
  });
  return row === undefined ? [] : [row];
};

const writeOne = async (deps: SyncListsDeps, input: SyncListsInput, roots: Roots, state: ListsState, read: TableRead, file: string): Promise<Done> => {
  const written = await deps.files.writeText(
    file,
    renderListDocument({ list: read.list, site: input.site.name, siteId: input.site.id, columns: read.table.columns, rows: read.table.rows, syncedAt: deps.clock.nowIso() })
  );
  const id = read.list.id;
  if (!written.ok) {
    deps.logger.warn('list.failed', { list: id, cause: written.error.kind });
    const attempt = nextAttempt(state.retry?.[id], read.table.fingerprint, read.list.name, written.error.message, dayOfRun(deps.clock.nowIso()));
    // Out of tries now: named under its own heading, not as a failure the next run will try again.
    const notes = isGivenUp(attempt, read.table.fingerprint) ? {} : { failed: [{ path: read.list.name, reason: written.error.message }] };
    return { apply: (carried) => ({ ...carried, retry: recordAttempt(carried.retry, id, attempt) }), counted: { failed: 1 }, notes };
  }
  const before = state.lists[id];
  const aside = before !== undefined && before.file !== file ? await moveAside(deps, before.file, 'supersede') : NOTHING_ASIDE;
  const record: ListRecord = { file, fingerprint: read.table.fingerprint, name: read.list.name };
  return {
    apply: (carried) => ({ ...withList(carried, id, record), retry: clearAttempt(carried.retry, id) }),
    counted: { converted: 1 },
    notes: {},
    rows: rowOf(deps, input, read, file, before, aside),
  };
};

const archiveGone = async (deps: SyncListsDeps, input: SyncListsInput, gone: { readonly id: string; readonly record: ListRecord }): Promise<Done> => {
  const aside = await moveAside(deps, gone.record.file, 'archive');
  return {
    apply: (carried) => withoutList(carried, gone.id),
    counted: { archived: 1 },
    notes: { archived: [{ path: gone.record.name, reason: 'no longer on the site' }] },
    rows: [removedChange(itemOf(deps, input, gone.id), gone.record.file, aside.moved[0]?.to)],
  };
};

const counted = (summary: RunSummary, results: ReadonlyArray<Done>): RunSummary =>
  results.reduce(
    (carried, done) => ({
      ...carried,
      converted: carried.converted + (done.counted.converted ?? 0),
      archived: carried.archived + (done.counted.archived ?? 0),
      failed: carried.failed + (done.counted.failed ?? 0),
    }),
    summary
  );

const noted = (notes: RunNotes, results: ReadonlyArray<Done>): RunNotes => ({
  ...notes,
  failed: [...notes.failed, ...results.flatMap((done) => done.notes.failed ?? [])],
  archived: [...notes.archived, ...results.flatMap((done) => done.notes.archived ?? [])],
});

// `rows` wait for the next state save, which hands them over first: a row is on disk before the state
// that stops the next run from giving it again.
type Progressing = {
  readonly summary: RunSummary;
  readonly notes: RunNotes;
  readonly state: ListsState;
  // The ledger as the run found it: an item out of tries since then is one this run gave up on.
  readonly before: ListsState['retry'];
  readonly rows: ReadonlyArray<Change>;
};

const fold = (carried: Progressing, results: ReadonlyArray<Done>): Progressing => ({
  summary: counted(carried.summary, results),
  notes: noted(carried.notes, results),
  state: results.reduce((state, done) => done.apply(state), carried.state),
  before: carried.before,
  rows: [...carried.rows, ...results.flatMap((done) => done.rows ?? [])],
});

const save = async (deps: SyncListsDeps, input: SyncListsInput, roots: Roots, progressing: Progressing): Promise<Result<Progressing, StepError>> => {
  const notes = withGaveUp(progressing.notes, gaveUpNotes(progressing.before, progressing.state.retry));
  const recorded = await recordAll(input, progressing.rows, { kind: 'lists', source: sourceLabel({ kind: 'lists', name: input.site.name }), notes });
  if (!recorded.ok) return recorded;
  const written = await deps.files.writeText(`${roots.root}/${LISTS_STATE_FILE}`, serializeListsState({ ...progressing.state, lastRun: deps.clock.nowIso() }));
  return written.ok ? ok({ ...progressing, rows: [] }) : failed('saveState', written.error.kind, written.error.message);
};

// The tables written before ask-marcel-office-sync kept the ids of their list get them one time, from the record of
// each list, with no new write of the table: one written in this run has them already and stays as it
// is. A table that will not take its ids is named as failed, and the next run tries again.
const stampTables = async (deps: SyncListsDeps, input: SyncListsInput, done: Progressing): Promise<Progressing> => {
  if (done.state.idsStamped === true) return done;
  const failures = await stampIds(
    deps.files,
    Object.entries(done.state.lists).map(([id, record]) => ({
      label: record.name,
      path: record.file,
      fields: [
        ['list_id', id],
        ['site_id', input.site.id],
      ],
    }))
  );
  if (failures.length > 0)
    return { ...done, summary: { ...done.summary, failed: done.summary.failed + failures.length }, notes: { ...done.notes, failed: [...done.notes.failed, ...failures] } };
  return { ...done, state: { ...done.state, idsStamped: true } };
};

// A list is worth writing when its fingerprint moved, its name changed, or it was never written, and it
// has not run out of tries on this fingerprint: the name is the file and the heading of the table. One
// that could not be read is counted apart, before any is written.
const changed = (state: ListsState, read: TableRead): boolean => {
  const record = state.lists[read.list.id];
  return record?.fingerprint !== read.table.fingerprint || record.name !== read.list.name;
};

const owed = (state: ListsState, reads: ReadonlyArray<Read>, today: string): ReadonlyArray<TableRead> =>
  reads.filter(hasTable).filter((read) => changed(state, read) && !isLeftAlone(state.retry?.[read.list.id], read.table.fingerprint, today));

// Every table a list other than this one holds, rewritten in this run or not. A rewritten list still
// holds its old table until its own write lands and puts it aside; handed to a namesake, that file
// would be put aside after the namesake's write, taking the namesake's fresh table with it.
const heldByOthers = (state: ListsState, id: string): ReadonlyArray<string> =>
  Object.entries(state.lists)
    .filter(([held]) => held !== id)
    .map(([, record]) => record.file);

// Paths settled one list at a time before the window's writes run side by side: two lists sharing a
// name must not both be handed the same file.
const planned = (
  roots: Roots,
  state: ListsState,
  reads: ReadonlyArray<TableRead>,
  budget: number | undefined
): ReadonlyArray<{ readonly read: TableRead; readonly file: string }> => {
  const handedOut = new Set<string>();
  return reads.map((read) => {
    const taken = new Set([...heldByOthers(state, read.list.id), ...handedOut]);
    const file = listFileFor(roots.root, read.list, taken, state.lists[read.list.id]?.file, budget);
    handedOut.add(file);
    return { read, file };
  });
};

const writeTables = async (
  deps: SyncListsDeps,
  input: SyncListsInput,
  roots: Roots,
  carried: Progressing,
  reads: ReadonlyArray<TableRead>
): Promise<Result<Progressing, StepError>> => {
  let progressing = carried;
  const plan = planned(roots, carried.state, reads, deps.pathBudget);
  for (let at = 0; at < plan.length; at += input.concurrency) {
    const window = plan.slice(at, at + input.concurrency);
    const results = await Promise.all(window.map((entry) => writeOne(deps, input, roots, progressing.state, entry.read, entry.file)));
    for (const entry of window) deps.progress.step(entry.read.list.name);
    const saved = await save(deps, input, roots, fold(progressing, results));
    if (!saved.ok) return saved;
    progressing = saved.value;
  }
  return ok(progressing);
};

export const createSyncLists =
  (run: SyncListsDeps): SyncLists =>
  async (input) => {
    const roots = rootsOf(run, input.site);
    const state: ListsState = { ...(await loadState(run, roots, input.site)), version: LISTS_STATE_VERSION };
    const deps: SyncListsDeps = { ...run, lastRun: state.lastRun };
    const listed = await deps.reader.lists(input.site.id);
    if (!listed.ok) return refusedStep('listLists', listed.error);
    const lists = listed.value.filter(isPeopleList);
    deps.logger.info('lists.listed', { site: input.site.id, lists: lists.length, passedOver: listed.value.length - lists.length });
    const reads: Read[] = [];
    for (const list of lists) reads.push(await readOne(deps, input.site.id, list));
    const work = owed(state, reads, dayOfRun(deps.clock.nowIso()));
    if (input.dryRun) return ok(runOf(input.site, { ...EMPTY, queued: work.length }, NO_NOTES));
    // Every list is read whole on every run, so one that could not be read is asked for again each
    // time: named as a failure for three runs, then given up on.
    const unread = reads.flatMap((read) => (read.failed === undefined ? [] : [{ id: read.list.id, name: read.list.name, reason: read.failed }]));
    const tried = triedReads(
      state.retry,
      reads.filter(hasTable).map((read) => read.list.id),
      unread
    );
    deps.progress.start(work.length, input.site.name);
    const opening = {
      summary: { ...EMPTY, failed: tried.tried },
      notes: { ...NO_NOTES, failed: tried.failed },
      state: { ...state, retry: tried.retry },
      before: state.retry,
      rows: [],
    };
    const written = await writeTables(deps, input, roots, opening, work);
    deps.progress.done();
    if (!written.ok) return written;
    const folded = fold(written.value, await Promise.all(goneLists(state, lists).map((entry) => archiveGone(deps, input, entry))));
    // A list the site no longer holds leaves the ledger too: given up on, it would be named in every report.
    const done = await stampTables(deps, input, { ...folded, state: { ...folded.state, retry: heldAttempts(folded.state.retry, new Set(lists.map((list) => list.id))) } });
    const saved = await save(deps, input, roots, done);
    if (!saved.ok) return saved;
    const notes = withGaveUp({ ...done.notes, givenUp: givenUpNotes(done.state.retry) }, gaveUpNotes(state.retry, done.state.retry));
    await writeReport(deps, input, roots.root, sourceLabel({ kind: 'lists', name: input.site.name }), done.summary, notes);
    return ok(runOf(input.site, done.summary, notes));
  };
