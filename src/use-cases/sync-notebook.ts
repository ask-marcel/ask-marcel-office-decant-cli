import { disambiguateSegment, idHash } from '../domain/kb-path.ts';
import { renderNotebookPage } from '../domain/notebook-document.ts';
import {
  NOTEBOOK_STATE_VERSION,
  emptyNotebookState,
  notebookRootName,
  notebookWorklist,
  parseNotebookState,
  pagesToWrite,
  serializeNotebookState,
  withPage,
  withoutPage,
} from '../domain/notebook-state.ts';
import { lostPicturesFailure, lostPicturesNotice, picturesLeft } from '../domain/notebook-pictures.ts';
import type { LostPicture } from '../domain/notebook-pictures.ts';
import type { ListedPage, NotebookState, PageRecord, PlannedPage } from '../domain/notebook-state.ts';
import type { Notebook, NotebookPage, NotebookSection } from '../domain/onenote.ts';
import type { Change } from '../domain/change-row.ts';
import { removedChange, writtenChange } from '../domain/item-change.ts';
import type { ItemOf } from '../domain/item-change.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import type { Clock } from './ports/clock.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { NotebookReader } from './ports/notebook-reader.ts';
import type { Progress } from './ports/progress.ts';
import { refusedStep } from './refused-step.ts';
import type { StepError } from './ports/step-error.ts';
import { folderFor } from './folder-owner.ts';
import type { OwnerOf } from './folder-owner.ts';
import { readState } from './state-file.ts';
import type { RunNotes, RunSummary, SourceRun } from './sync-site.ts';
import { writeReport } from './sync-site.ts';
import { clearAttempt, gaveUpNotes, givenUpNotes, heldAttempts, isGivenUp, lastAsked, nextAttempt, recordAttempt, triedReads, withRefusedDays } from '../domain/retry-ledger.ts';
import type { Attempts, Unread } from '../domain/retry-ledger.ts';
import { NOT_BY_DAY, dayOfRun, isBusy, isBusyKind, lastTriesLast } from '../domain/retry-policy.ts';
import { tried } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import { withGaveUp } from '../domain/report.ts';
import { letGo, setAside } from './put-aside.ts';
import type { SetAside, WriteDown } from './put-aside.ts';
import { recordAll } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';
import { stampIds } from './stamp-ids.ts';

// The kind of this source, in the run it answers with and in its dry run.
const KIND = 'notebook' as const;

export const NOTEBOOK_STATE_FILE = '.sync-state.json';

export type SyncNotebookDeps = {
  // How the one try a day of an item out of tries is made. Absent, it is made like any other.
  readonly lastTries?: LastTries;
  readonly reader: NotebookReader;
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
  // Whose folder it is when its record does not say it. Absent, such a folder is free.
  readonly ownerOf?: OwnerOf;
};

// Only pages last changed on or after `since` are written; absent, every page is.
// `recordChanges` takes the rows of the pages, before each save of the state; absent, no row is kept.
export type SyncNotebookInput = RunFiles & {
  readonly notebook: Notebook;
  readonly dryRun: boolean;
  readonly concurrency: number;
  readonly since?: string;
};

export type SyncNotebook = (input: SyncNotebookInput) => Promise<Result<SourceRun, StepError>>;

const EMPTY: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

const failed = (step: string, cause: string, message: string): Result<never, StepError> => ({ ok: false, error: { step, cause, message } });

type Roots = { readonly root: string };

const rootsFor = (kbRoot: string, segment: string): Roots => ({ root: `${kbRoot}/${segment}` });

const loadState = async (deps: SyncNotebookDeps, root: string, notebook: Notebook): Promise<Result<NotebookState | undefined, StepError>> =>
  readState(deps.files, `${root}/${NOTEBOOK_STATE_FILE}`, parseNotebookState, ({ message }) =>
    deps.logger.warn('notebook-state.unreadable', { notebook: notebook.id, cause: message })
  );

type Resolved = { readonly roots: Roots; readonly state: NotebookState };

// Two notebooks can carry one name (every site's default notebook is named after the site, and two
// sites can share a name), so a folder already claimed by another notebook's state is left to it
// and this one takes the id-suffixed folder a site does in the same case. A state this code cannot
// read is left where it is and started over in memory, never written back over.
const resolve = async (deps: SyncNotebookDeps, notebook: Notebook): Promise<Result<Resolved, StepError>> => {
  const plain = rootsFor(deps.kbRoot, notebookRootName(notebook.name));
  const held = await loadState(deps, plain.root, notebook);
  if (!held.ok) return held;
  const suffixed = notebookRootName(disambiguateSegment(notebook.name, idHash(notebook.id)));
  const own = rootsFor(deps.kbRoot, suffixed);
  const placed = await folderFor(deps, { kind: KIND, id: notebook.id, name: notebook.name }, { plain: notebookRootName(notebook.name), suffixed });
  if (!placed.ok) return placed;
  const isPlain = placed.value !== suffixed && (held.value === undefined || held.value.source.id === notebook.id);
  if (isPlain) return ok({ roots: plain, state: held.value ?? emptyNotebookState(notebook) });
  const state = await loadState(deps, own.root, notebook);
  return state.ok ? ok({ roots: own, state: state.value ?? emptyNotebookState(notebook) }) : state;
};

type Listing = {
  readonly pages: ReadonlyArray<ListedPage>;
  readonly unreadSections: ReadonlyArray<string>;
  readonly listed: ReadonlyArray<string>;
  readonly unread: ReadonlyArray<Unread>;
};

// A section has no version to tell an edit by, and its key sits apart from every page id.
const sectionKey = (section: NotebookSection): string => `section:${section.id}`;

const placeOf = (section: NotebookSection): string => [section.group, section.name].filter((part) => part.length > 0).join('/');

// Every section, every page in it. A section whose pages cannot be listed costs that section and
// not the run: it is named as failed and its pages on disk are left where they are.
const listPages = async (deps: SyncNotebookDeps, notebook: Notebook, sections: ReadonlyArray<NotebookSection>): Promise<Listing> => {
  const pages: ListedPage[] = [];
  const unreadSections: string[] = [];
  const listed: string[] = [];
  const unread: Unread[] = [];
  for (const section of sections) {
    const answer = await deps.reader.pages(notebook, section.id);
    if (!answer.ok) {
      unreadSections.push(section.id);
      unread.push({ id: sectionKey(section), name: placeOf(section), reason: answer.error.message });
      continue;
    }
    listed.push(sectionKey(section));
    pages.push(...answer.value.map((page) => ({ page, section })));
  }
  return { pages, unreadSections, listed, unread };
};

type Done = {
  readonly apply: (state: NotebookState) => NotebookState;
  readonly counted: Partial<RunSummary>;
  readonly notes: Partial<RunNotes>;
  readonly rows?: ReadonlyArray<Change>;
  // Microsoft was busy or did not answer.
  readonly busy?: boolean;
};

// A page not asked for in this run: it stays as it was.
const NOT_ASKED: Done = { apply: (carried) => carried, counted: {}, notes: {} };

// A note this run lets go goes under the archive; the place it went is what its row names.
const moveAside = async (deps: SyncNotebookDeps, output: string, what: string): Promise<SetAside> => {
  const aside = await setAside(deps, [output]);
  await letGo(deps, aside);
  for (const missed of aside.failed) deps.logger.warn(`${what}.failed`, { path: missed.path, cause: missed.error.kind });
  return aside;
};

const NOTHING_ASIDE: SetAside = { moved: [], failed: [] };

const itemOf = (deps: SyncNotebookDeps, input: SyncNotebookInput, id: string): ItemOf => ({ sourceKind: 'notebook', source: input.notebook.name, key: id, kbRoot: deps.kbRoot });

const rowsOf = (row: Change | undefined): ReadonlyArray<Change> => (row === undefined ? [] : [row]);

const reportName = (entry: ListedPage): string => `${placeOf(entry.section)}/${entry.page.title}`;

// What a page that landed without some of its pictures adds: a failure and a try, for a picture that
// was refused, and nothing for one that is too large, which its note says.
type Owing = { readonly retry: (ledger: Attempts | undefined) => Attempts | undefined; readonly failed: number; readonly notes: Partial<RunNotes>; readonly busy?: boolean };

const owingFor = (deps: SyncNotebookDeps, state: NotebookState, entry: ListedPage, lost: ReadonlyArray<LostPicture>): Owing => {
  const { id, lastModified } = entry.page;
  const failure = lostPicturesFailure(lost);
  if (failure === undefined) return { retry: (ledger) => clearAttempt(ledger, id), failed: 0, notes: {} };
  deps.logger.warn('page.pictures-failed', { page: id, pictures: lost.length });
  const today = dayOfRun(deps.clock.nowIso());
  const known = state.retry?.[id];
  const next = nextAttempt(known, lastModified, reportName(entry), failure.reason, failure.known ? today : NOT_BY_DAY);
  const attempt = withRefusedDays(known, next, failure.lasting ? today : undefined);
  const notes = isGivenUp(attempt, lastModified) ? {} : { failed: [{ path: reportName(entry), reason: failure.reason }] };
  return { retry: (ledger) => recordAttempt(ledger, id, attempt), failed: 1, notes, busy: isBusy(failure.reason) };
};

// The note on disk is of this version of the page and shows more of its pictures than the new reading.
const holdsMore = async (deps: SyncNotebookDeps, before: PageRecord | undefined, page: NotebookPage, markdown: string): Promise<boolean> => {
  if (before?.lastModified !== page.lastModified) return false;
  const note = await deps.files.readText(before.file);
  return note.ok && picturesLeft(note.value).length < picturesLeft(markdown).length;
};

const notWritten = (deps: SyncNotebookDeps, state: NotebookState, entry: ListedPage, error: { readonly kind: string; readonly message: string }): Done => {
  const { id, lastModified } = entry.page;
  deps.logger.warn('page.failed', { page: id, cause: error.kind });
  const attempt = nextAttempt(state.retry?.[id], lastModified, reportName(entry), error.message, dayOfRun(deps.clock.nowIso()));
  // Out of tries now: named under its own heading, not as a failure the next run will try again.
  const notes = isGivenUp(attempt, lastModified) ? {} : { failed: [{ path: reportName(entry), reason: error.message }] };
  return { apply: (carried) => ({ ...carried, retry: recordAttempt(carried.retry, id, attempt) }), counted: { failed: 1 }, notes, busy: isBusyKind(error.kind) };
};

const writeOne = async (deps: SyncNotebookDeps, input: SyncNotebookInput, roots: Roots, state: NotebookState, planned: PlannedPage): Promise<Done> => {
  const { entry, file } = planned;
  const lost: LostPicture[] = [];
  const markdown = await deps.reader.pageMarkdown(input.notebook, entry.page.id, (picture) => lost.push(picture));
  if (markdown.ok && (await holdsMore(deps, state.pages[entry.page.id], entry.page, markdown.value))) {
    const { retry, failed: missed, notes, busy } = owingFor(deps, state, entry, lost);
    return { apply: (carried) => ({ ...carried, retry: retry(carried.retry) }), counted: { failed: missed }, notes, busy };
  }
  const written = markdown.ok
    ? await deps.files.writeText(
        file,
        renderNotebookPage({
          entry,
          notebook: input.notebook.name,
          notebookId: input.notebook.id,
          markdown: markdown.value,
          notice: lostPicturesNotice(lost),
          syncedAt: deps.clock.nowIso(),
        })
      )
    : markdown;
  const id = entry.page.id;
  if (!written.ok) return notWritten(deps, state, entry, written.error);
  const before = state.pages[id];
  const aside = before !== undefined && before.file !== file ? await moveAside(deps, before.file, 'supersede') : NOTHING_ASIDE;
  const record: PageRecord = { file, lastModified: entry.page.lastModified, title: entry.page.title, section: entry.section.id };
  const row = writtenChange({
    item: itemOf(deps, input, id),
    before: before === undefined ? undefined : { file: before.file, version: before.lastModified },
    after: { file, version: entry.page.lastModified },
    when: entry.page.lastModified,
    archived: aside.moved[0]?.to,
  });
  const owing = owingFor(deps, state, entry, lost);
  return {
    apply: (carried) => ({ ...withPage(carried, id, record), retry: owing.retry(carried.retry) }),
    counted: { converted: 1, failed: owing.failed },
    notes: owing.notes,
    busy: owing.busy,
    rows: rowsOf(row),
  };
};

// A page out of tries has its one try a day, which the run can leave for the next one.
const writeOrLeave = async (deps: SyncNotebookDeps, input: SyncNotebookInput, roots: Roots, state: NotebookState, planned: PlannedPage): Promise<Done> => {
  const { page } = planned.entry;
  const done = await tried(
    deps.lastTries,
    isGivenUp(state.retry?.[page.id], page.lastModified),
    async () => writeOne(deps, input, roots, state, planned),
    (one) => one.busy === true
  );
  return done ?? NOT_ASKED;
};

const archiveGone = async (deps: SyncNotebookDeps, input: SyncNotebookInput, gone: { readonly id: string; readonly record: PageRecord }): Promise<Done> => {
  const aside = await moveAside(deps, gone.record.file, 'archive');
  return {
    apply: (carried) => withoutPage(carried, gone.id),
    counted: { archived: 1 },
    notes: { archived: [{ path: gone.record.title, reason: 'no longer in the notebook' }] },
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
  readonly state: NotebookState;
  // The ledger as the run found it: an item out of tries since then is one this run gave up on.
  readonly before: NotebookState['retry'];
  readonly rows: ReadonlyArray<Change>;
};

const fold = (carried: Progressing, results: ReadonlyArray<Done>): Progressing => ({
  summary: counted(carried.summary, results),
  notes: noted(carried.notes, results),
  state: results.reduce((state, done) => done.apply(state), carried.state),
  before: carried.before,
  rows: [...carried.rows, ...results.flatMap((done) => done.rows ?? [])],
});

// The notes written before ask-marcel-office-sync kept the ids of their page get them one time, from the record of
// each page, with no read of the page: a note written in this run has them already and stays as it
// is. A note that will not take its ids is named as failed, and the next run tries again.
const stampNotes = async (deps: SyncNotebookDeps, input: SyncNotebookInput, done: Progressing): Promise<Progressing> => {
  if (done.state.idsStamped === true) return done;
  const failures = await stampIds(
    deps.files,
    Object.entries(done.state.pages).map(([id, record]) => ({
      label: record.title,
      path: record.file,
      fields: [
        ['page_id', id],
        ['section_id', record.section],
        ['notebook_id', input.notebook.id],
      ],
    }))
  );
  if (failures.length > 0)
    return { ...done, summary: { ...done.summary, failed: done.summary.failed + failures.length }, notes: { ...done.notes, failed: [...done.notes.failed, ...failures] } };
  return { ...done, state: { ...done.state, idsStamped: true } };
};

const save = async (deps: SyncNotebookDeps, input: SyncNotebookInput, roots: Roots, progressing: Progressing): Promise<Result<Progressing, StepError>> => {
  const notes = withGaveUp(progressing.notes, gaveUpNotes(progressing.before, progressing.state.retry));
  const recorded = await recordAll(input, progressing.rows, { kind: KIND, source: input.notebook.name, notes });
  if (!recorded.ok) return recorded;
  const written = await deps.files.writeText(`${roots.root}/${NOTEBOOK_STATE_FILE}`, serializeNotebookState({ ...progressing.state, lastRun: deps.clock.nowIso() }));
  return written.ok ? ok({ ...progressing, rows: [] }) : failed('saveState', written.error.kind, written.error.message);
};

const writePages = async (
  deps: SyncNotebookDeps,
  input: SyncNotebookInput,
  roots: Roots,
  carried: Progressing,
  planned: ReadonlyArray<PlannedPage>
): Promise<Result<Progressing, StepError>> => {
  let progressing = carried;
  for (let at = 0; at < planned.length; at += input.concurrency) {
    const window = planned.slice(at, at + input.concurrency);
    const results = await Promise.all(window.map((entry) => writeOrLeave(deps, input, roots, progressing.state, entry)));
    for (const entry of window) deps.progress.step(entry.entry.page.title.length > 0 ? entry.entry.page.title : '(untitled page)');
    const saved = await save(deps, input, roots, fold(progressing, results));
    if (!saved.ok) return saved;
    progressing = saved.value;
  }
  return ok(progressing);
};

export const createSyncNotebook =
  (run: SyncNotebookDeps): SyncNotebook =>
  async (input) => {
    const resolved = await resolve(run, input.notebook);
    if (!resolved.ok) return resolved;
    const { roots, state } = resolved.value;
    const deps: SyncNotebookDeps = { ...run, lastRun: state.lastRun };
    const sections = await deps.reader.sections(input.notebook);
    if (!sections.ok) return refusedStep('listSections', sections.error);
    const listing = await listPages(deps, input.notebook, sections.value);
    const work = notebookWorklist({ ...state, version: NOTEBOOK_STATE_VERSION }, listing.pages, listing.unreadSections, input.since, dayOfRun(deps.clock.nowIso()));
    const ordered = lastTriesLast(work.write, ({ page }) => lastAsked(state.retry?.[page.id], page.lastModified));
    const planned = pagesToWrite(roots.root, state, listing.pages, ordered, deps.pathBudget);
    deps.logger.info('notebook.listed', { notebook: input.notebook.id, sections: sections.value.length, pages: listing.pages.length, changed: planned.length });
    if (input.dryRun) return ok({ id: input.notebook.id, kind: KIND, source: input.notebook.name, summary: { ...EMPTY, queued: planned.length }, notes: NO_NOTES });
    deps.progress.start(planned.length, input.notebook.name);
    // A section whose pages cannot be listed is asked for on every run: named as a failure for three
    // runs, then given up on.
    const tried = triedReads(state.retry, listing.listed, listing.unread);
    const opening: Progressing = {
      summary: { ...EMPTY, failed: tried.tried },
      notes: { ...NO_NOTES, failed: tried.failed },
      state: { ...state, retry: tried.retry },
      before: state.retry,
      rows: [],
    };
    const written = await writePages(deps, input, roots, opening, planned);
    deps.progress.done();
    if (!written.ok) return written;
    const folded = fold(written.value, await Promise.all(work.archive.map((entry) => archiveGone(deps, input, entry))));
    // A page or a section the notebook no longer holds leaves the ledger too: given up on, it would be
    // named in every report. A page in a section that could not be listed is tried again once its
    // section lists, which costs a try and loses nothing.
    const held = new Set([...listing.pages.map((entry) => entry.page.id), ...sections.value.map(sectionKey)]);
    const done = await stampNotes(deps, input, { ...folded, state: { ...folded.state, retry: heldAttempts(folded.state.retry, held) } });
    const saved = await save(deps, input, roots, done);
    if (!saved.ok) return saved;
    const notes = withGaveUp({ ...done.notes, givenUp: givenUpNotes(done.state.retry) }, gaveUpNotes(state.retry, done.state.retry));
    await writeReport(deps, input, roots.root, input.notebook.name, done.summary, notes);
    return ok({ id: input.notebook.id, kind: KIND, source: input.notebook.name, summary: done.summary, notes });
  };
