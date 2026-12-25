import type { Change } from '../domain/change-row.ts';
import { assembleDirectory, personMarks, renderOrgChart, renderPersonDocument } from '../domain/directory.ts';
import { removedChange, writtenChange } from '../domain/item-change.ts';
import type { ItemOf } from '../domain/item-change.ts';
import type { Colleague, FileOf } from '../domain/directory.ts';
import {
  PEOPLE_COMMAND,
  PEOPLE_ID,
  PEOPLE_NAME,
  PEOPLE_STATE_VERSION,
  emptyPeopleState,
  parsePeopleState,
  peopleWorklist,
  planPersonFiles,
  serializePeopleState,
  withPerson,
  withoutPerson,
} from '../domain/people-state.ts';
import type { PeopleState, PersonRecord, PlannedPerson } from '../domain/people-state.ts';
import type { Person } from '../domain/person.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import type { Clock } from './ports/clock.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { PeopleReader } from './ports/people-reader.ts';
import type { Progress } from './ports/progress.ts';
import { refusedStep } from './refused-step.ts';
import type { StepError } from './ports/step-error.ts';
import { readState } from './state-file.ts';
import type { TeamReader } from './ports/team-reader.ts';
import type { RunNotes, RunSummary, SourceRun } from './sync-site.ts';
import { writeReport } from './sync-site.ts';
import { UNREAD, clearAttempt, gaveUpNotes, givenUpNotes, heldAttempts, isGivenUp, nextAttempt, recordAttempt, triedReads } from '../domain/retry-ledger.ts';
import { withGaveUp } from '../domain/report.ts';
import type { Unread } from '../domain/retry-ledger.ts';
import { dayOfRun } from '../domain/retry-policy.ts';
import { letGo, setAside } from './put-aside.ts';
import type { SetAside, WriteDown } from './put-aside.ts';
import { recordAll } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';
import { stampIds } from './stamp-ids.ts';

// The kind of this source, in the run it answers with and in its dry run.
const KIND = 'people' as const;

export const PEOPLE_STATE_FILE = '.sync-state.json';

export const ORG_CHART_FILE = '_org-chart.md';

export type SyncPeopleDeps = {
  readonly reader: PeopleReader;
  // The Teams are what the directory is enumerated through, and listing them is the team reader's
  // business already; this needs only that one half of it.
  readonly teams: Pick<TeamReader, 'listTeams'>;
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

export type SyncPeopleInput = RunFiles & { readonly dryRun: boolean; readonly concurrency: number };

export type SyncPeople = (input: SyncPeopleInput) => Promise<Result<SourceRun, StepError>>;

const EMPTY: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

const failed = (step: string, cause: string, message: string): Result<never, StepError> => ({ ok: false, error: { step, cause, message } });

export const peopleRoot = (kbRoot: string): string => `${kbRoot}/${PEOPLE_NAME}`;

const loadState = async (deps: SyncPeopleDeps): Promise<Result<PeopleState, StepError>> => {
  const held = await readState(deps.files, `${peopleRoot(deps.kbRoot)}/${PEOPLE_STATE_FILE}`, parsePeopleState, ({ message }) =>
    deps.logger.warn('people-state.unreadable', { cause: message })
  );
  return held.ok ? ok(held.value ?? emptyPeopleState()) : held;
};

// Everyone the rosters name, by user id: the name the roster gave them, which is what a person who
// then cannot be read is reported under, and the Teams they are in. One record per person rather
// than two maps, so there is no second lookup that could miss.
type Listed = { readonly name: string; readonly teams: ReadonlyArray<string> };

type Rosters = Readonly<Record<string, Listed>>;

const rosters = async (deps: SyncPeopleDeps): Promise<Result<Rosters, StepError>> => {
  const teams = await deps.teams.listTeams();
  if (!teams.ok) return refusedStep('listTeams', teams.error);
  const listed: Record<string, Listed> = {};
  for (const team of teams.value) {
    const members = await deps.reader.teamMembers(team.id);
    if (!members.ok) return refusedStep('listMembers', members.error);
    for (const member of members.value) listed[member.userId] = { name: member.name, teams: [...(listed[member.userId]?.teams ?? []), team.name] };
  }
  deps.logger.info('people.listed', { teams: teams.value.length, people: Object.keys(listed).length });
  return ok(listed);
};

// Rosters that name nobody while people are on record are a Graph answer gone wrong, a lost permission
// most often, not a directory emptied in a day: the run stops before it puts every page aside.
const emptyRosters = (state: PeopleState, listed: Rosters): Result<never, StepError> | undefined => {
  const held = Object.keys(state.people).length;
  if (Object.keys(listed).length > 0 || held === 0) return undefined;
  return failed(
    'listMembers',
    'empty',
    `the Team rosters name nobody, and ${held} ${held === 1 ? 'person is' : 'people are'} on record: nothing was put aside. Check that the account can still read its Teams`
  );
};

type Profiles = { readonly people: ReadonlyArray<Person>; readonly unread: ReadonlyArray<Unread> };

// One call per person, a window at a time. A profile that cannot be read costs that person and not
// the run: they are reported, kept where they were on disk, and asked for again next time.
const profiles = async (deps: SyncPeopleDeps, input: SyncPeopleInput, listed: Rosters): Promise<Profiles> => {
  const entries = Object.entries(listed);
  const people: Person[] = [];
  const unread: Unread[] = [];
  deps.progress.start(entries.length, PEOPLE_NAME);
  for (let at = 0; at < entries.length; at += input.concurrency) {
    const window = entries.slice(at, at + input.concurrency);
    const answers = await Promise.all(window.map(([id, who]) => deps.reader.profile(id).then((answer) => ({ id, who, answer }))));
    for (const { id, who, answer } of answers) {
      deps.progress.step(who.name);
      if (answer.ok) people.push(answer.value);
      else unread.push({ id, name: who.name, reason: answer.error.message });
    }
  }
  deps.progress.done();
  return { people, unread };
};

const baseName = (file: string): string => file.slice(file.lastIndexOf('/') + 1);

// Where a colleague's page is, for the links between pages. Only a colleague has one, and a person
// whose profile would not read this run, whose page stays: a manager who has left is named without a
// link rather than linked to a page about to be put aside.
const filesOf = (planned: ReadonlyArray<PlannedPerson>, directory: ReadonlyArray<Colleague>, state: PeopleState, kept: ReadonlySet<string>): FileOf => {
  const files = new Map(planned.map((entry) => [entry.colleague.person.id, baseName(entry.file)]));
  for (const id of [...directory.map((colleague) => colleague.person.id), ...kept]) {
    const record = state.people[id];
    if (!files.has(id) && record !== undefined) files.set(id, baseName(record.file));
  }
  return (id) => files.get(id);
};

type Done = {
  readonly apply: (state: PeopleState) => PeopleState;
  readonly counted: Partial<RunSummary>;
  readonly notes: Partial<RunNotes>;
  readonly rows?: ReadonlyArray<Change>;
};

const NOTHING_ASIDE: SetAside = { moved: [], failed: [] };

// A page this run lets go goes under the archive; the place it went is what its row names.
const moveAside = async (deps: SyncPeopleDeps, output: string, what: string): Promise<SetAside> => {
  const aside = await setAside(deps, [output]);
  await letGo(deps, aside);
  for (const missed of aside.failed) deps.logger.warn(`${what}.failed`, { path: missed.path, cause: missed.error.kind });
  return aside;
};

const archiveSuperseded = async (deps: SyncPeopleDeps, before: PersonRecord | undefined, after: string): Promise<SetAside> =>
  before === undefined || before.file === after ? NOTHING_ASIDE : moveAside(deps, before.file, 'supersede');

const itemOf = (deps: SyncPeopleDeps, id: string): ItemOf => ({ sourceKind: 'people', source: PEOPLE_NAME, key: id, kbRoot: deps.kbRoot });

// The directory gives no time of change, so a row of a person has none.
const rowOf = (deps: SyncPeopleDeps, id: string, before: PersonRecord | undefined, record: PersonRecord, aside: SetAside): ReadonlyArray<Change> => {
  const row = writtenChange({
    item: itemOf(deps, id),
    before: before === undefined ? undefined : { file: before.file, version: before.fingerprint, ...(before.marks === undefined ? {} : { marks: before.marks }) },
    after: { file: record.file, version: record.fingerprint, ...(record.marks === undefined ? {} : { marks: record.marks }) },
    archived: aside.moved[0]?.to,
  });
  return row === undefined ? [] : [row];
};

const writeOne = async (deps: SyncPeopleDeps, state: PeopleState, planned: PlannedPerson, fileOf: FileOf): Promise<Done> => {
  const { colleague, file } = planned;
  const written = await deps.files.writeText(file, renderPersonDocument({ colleague, fileOf, syncedAt: deps.clock.nowIso() }));
  const id = colleague.person.id;
  if (!written.ok) {
    deps.logger.warn('person.failed', { person: id, cause: written.error.kind });
    const attempt = nextAttempt(state.retry?.[id], colleague.fingerprint, colleague.person.name, written.error.message, dayOfRun(deps.clock.nowIso()));
    // Out of tries now: named under its own heading, not as a failure the next run will try again.
    const notes = isGivenUp(attempt, colleague.fingerprint) ? {} : { failed: [{ path: colleague.person.name, reason: written.error.message }] };
    return { apply: (carried) => ({ ...carried, retry: recordAttempt(carried.retry, id, attempt) }), counted: { failed: 1 }, notes };
  }
  const before = state.people[id];
  const aside = await archiveSuperseded(deps, before, file);
  const record: PersonRecord = { file, name: colleague.person.name, fingerprint: colleague.fingerprint, marks: personMarks(colleague) };
  return {
    apply: (carried) => ({ ...withPerson(carried, id, record), retry: clearAttempt(carried.retry, id) }),
    counted: { converted: 1 },
    notes: {},
    rows: rowOf(deps, id, before, record, aside),
  };
};

const archiveGone = async (deps: SyncPeopleDeps, gone: { readonly id: string; readonly record: PersonRecord }): Promise<Done> => {
  const aside = await moveAside(deps, gone.record.file, 'archive');
  return {
    apply: (carried) => withoutPerson(carried, gone.id),
    counted: { archived: 1 },
    notes: { archived: [{ path: gone.record.name, reason: 'no longer in the directory' }] },
    rows: [removedChange(itemOf(deps, gone.id), gone.record.file, aside.moved[0]?.to)],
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
  readonly state: PeopleState;
  // The ledger as the run found it: an item out of tries since then is one this run gave up on.
  readonly before: PeopleState['retry'];
  readonly rows: ReadonlyArray<Change>;
};

const fold = (carried: Progressing, results: ReadonlyArray<Done>): Progressing => ({
  summary: counted(carried.summary, results),
  notes: noted(carried.notes, results),
  state: results.reduce((state, done) => done.apply(state), carried.state),
  before: carried.before,
  rows: [...carried.rows, ...results.flatMap((done) => done.rows ?? [])],
});

const save = async (deps: SyncPeopleDeps, input: SyncPeopleInput, progressing: Progressing): Promise<Result<Progressing, StepError>> => {
  const notes = withGaveUp(progressing.notes, gaveUpNotes(progressing.before, progressing.state.retry));
  const recorded = await recordAll(input, progressing.rows, { kind: KIND, source: PEOPLE_NAME, notes });
  if (!recorded.ok) return recorded;
  const written = await deps.files.writeText(`${peopleRoot(deps.kbRoot)}/${PEOPLE_STATE_FILE}`, serializePeopleState({ ...progressing.state, lastRun: deps.clock.nowIso() }));
  return written.ok ? ok({ ...progressing, rows: [] }) : failed('saveState', written.error.kind, written.error.message);
};

// The pages written before ask-marcel-office-sync kept the id of their person get it one time, from the record of
// each person, with no new write of the page: one written in this run has it already and stays as it
// is. A page that will not take its id is named as failed, and the next run tries again.
const stampPages = async (deps: SyncPeopleDeps, done: Progressing): Promise<Progressing> => {
  if (done.state.idsStamped === true) return done;
  const failures = await stampIds(
    deps.files,
    Object.entries(done.state.people).map(([id, record]) => ({ label: record.name, path: record.file, fields: [['user_id', id]] }))
  );
  if (failures.length > 0)
    return { ...done, summary: { ...done.summary, failed: done.summary.failed + failures.length }, notes: { ...done.notes, failed: [...done.notes.failed, ...failures] } };
  return { ...done, state: { ...done.state, idsStamped: true } };
};

const writePages = async (
  deps: SyncPeopleDeps,
  input: SyncPeopleInput,
  carried: Progressing,
  planned: ReadonlyArray<PlannedPerson>,
  fileOf: FileOf
): Promise<Result<Progressing, StepError>> => {
  let progressing = carried;
  for (let at = 0; at < planned.length; at += input.concurrency) {
    const results = await Promise.all(planned.slice(at, at + input.concurrency).map((entry) => writeOne(deps, progressing.state, entry, fileOf)));
    const saved = await save(deps, input, fold(progressing, results));
    if (!saved.ok) return saved;
    progressing = saved.value;
  }
  return ok(progressing);
};

// The chart is drawn from the whole directory, so it is written again whenever any page was, and
// not otherwise: an unchanged directory leaves it exactly as it was.
const writeOrgChart = async (deps: SyncPeopleDeps, directory: ReadonlyArray<Colleague>, fileOf: FileOf): Promise<PeopleState['chart']> => {
  const written = await deps.files.writeText(`${peopleRoot(deps.kbRoot)}/${ORG_CHART_FILE}`, renderOrgChart(directory, fileOf));
  if (written.ok) return undefined;
  deps.logger.warn('org-chart.failed', { cause: written.error.kind });
  return 'unwritten';
};

// The chart is drawn from the profiles that read, so one drawn while a profile would not read left
// that person out. It is drawn again when a page was written or put aside, and when a profile the
// ledger held as unread reads again, though no page changes for it.
const chartOwed = (state: PeopleState, work: { readonly write: ReadonlyArray<unknown>; readonly archive: ReadonlyArray<unknown> }, read: ReadonlyArray<Person>): boolean =>
  state.chart === 'unwritten' || work.write.length + work.archive.length > 0 || read.some((person) => state.retry?.[person.id]?.version === UNREAD);

const finish = async (deps: SyncPeopleDeps, input: SyncPeopleInput, before: PeopleState, done: Progressing): Promise<Result<SourceRun, StepError>> => {
  const saved = await save(deps, input, done);
  if (!saved.ok) return saved;
  const notes = withGaveUp({ ...done.notes, givenUp: givenUpNotes(done.state.retry) }, gaveUpNotes(before.retry, done.state.retry));
  const told = notes.failed.length + notes.givenUp.length === 0 ? notes : { ...notes, askAgain: PEOPLE_COMMAND };
  await writeReport(deps, input, peopleRoot(deps.kbRoot), PEOPLE_NAME, done.summary, told);
  return ok({ id: PEOPLE_ID, kind: KIND, source: PEOPLE_NAME, summary: done.summary, notes: told });
};

export const createSyncPeople =
  (run: SyncPeopleDeps): SyncPeople =>
  async (input) => {
    const held = await loadState(run);
    if (!held.ok) return held;
    const state: PeopleState = { ...held.value, version: PEOPLE_STATE_VERSION };
    const deps: SyncPeopleDeps = { ...run, lastRun: state.lastRun };
    const listed = await rosters(deps);
    if (!listed.ok) return listed;
    const nobody = emptyRosters(state, listed.value);
    if (nobody !== undefined) return nobody;
    const read = await profiles(deps, input, listed.value);
    // A person whose profile would not read keeps the page on record, and so does the link to it.
    const kept = new Set(read.unread.map((entry) => entry.id).filter((id) => state.people[id] !== undefined));
    const directory = assembleDirectory(read.people, Object.fromEntries(Object.entries(listed.value).map(([id, who]) => [id, who.teams])), kept);
    const work = peopleWorklist(
      state,
      directory,
      read.unread.map((entry) => entry.id),
      dayOfRun(deps.clock.nowIso())
    );
    if (input.dryRun) return ok({ id: PEOPLE_ID, kind: KIND, source: PEOPLE_NAME, summary: { ...EMPTY, queued: work.write.length }, notes: NO_NOTES });
    const planned = planPersonFiles(peopleRoot(deps.kbRoot), work.write, state, deps.pathBudget);
    const fileOf = filesOf(planned, directory, state, kept);
    // Every profile is read on every run, since the rosters are read whole: one Graph will not hand
    // over is named as a failure for three runs, then given up on.
    const tried = triedReads(
      state.retry,
      read.people.map((person) => person.id),
      read.unread
    );
    const unread: RunNotes = { ...NO_NOTES, failed: tried.failed };
    const written = await writePages(
      deps,
      input,
      {
        summary: { ...EMPTY, failed: tried.tried },
        notes: unread,
        state: { ...state, retry: tried.retry, chart: 'unwritten' },
        before: state.retry,
        rows: [],
      },
      planned,
      fileOf
    );
    if (!written.ok) return written;
    const folded = fold(written.value, await Promise.all(work.archive.map((entry) => archiveGone(deps, entry))));
    // Whoever left every roster leaves the ledger too: given up on, they would be named in every report.
    const done = await stampPages(deps, { ...folded, state: { ...folded.state, retry: heldAttempts(folded.state.retry, new Set(Object.keys(listed.value))) } });
    const chart = chartOwed(state, work, read.people) ? await writeOrgChart(deps, directory, fileOf) : undefined;
    return finish(deps, input, state, { ...done, state: { ...done.state, chart } });
  };
