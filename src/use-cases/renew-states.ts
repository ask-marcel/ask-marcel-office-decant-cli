import { safeSegment } from '../domain/kb-path.ts';
import { isDone, owesItsList, sourceOfKey, withSource } from '../domain/chosen-sources.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { isCategoryFolder, kindOfFolder, recordedId, savedAt } from '../domain/source-states.ts';
import type { Restart } from '../domain/source-states.ts';
import { sourceKey, sourceLabel } from '../domain/sync-state.ts';
import type { ChosenSource } from '../domain/chosen-sources.ts';
import { restartAt } from './cursor-files.ts';
import type { ChosenStore } from './chosen-store.ts';
import type { Clock } from './ports/clock.ts';
import type { Files, FilesError } from './ports/files.ts';
import type { StepError } from './ports/step-error.ts';
import { placeAside } from './put-aside.ts';
import type { Repairs } from './repairs.ts';
import { withReread } from './reread-sources.ts';
import type { Reread, RereadStore } from './reread-sources.ts';
import type { RunRefusals } from './run-refusals.ts';
import { STATE_FILE_NAME, refusedFolder } from './state-file.ts';
import type { RunNotes, RunSummary, SourceRun } from './sync-site.ts';

export type RenewStatesDeps = {
  readonly files: Files;
  readonly clock: Clock;
  readonly kbRoot: string;
  readonly chosen: ChosenStore;
  readonly repairs: Pick<Repairs, 'rereads'>;
  readonly rereads: RereadStore;
  // Told of each record that the disk refuses, and of each folder of sources: nothing of them is read in this run.
  readonly refusals: Pick<RunRefusals, 'start' | 'refuse'>;
};

// A source whose damaged state was put aside, and what is said of it to the person.
export type RenewedState = { readonly id: string; readonly source: Restart['source']; readonly line: string };

export type RenewStates = {
  readonly renew: () => Promise<Result<ReadonlyArray<RenewedState>, StepError>>;
  // Before each source, and when it came to its end: the sources of a run go one after the other, so a record that was saved
  // between the two is the one of this source. With nothing refused, all of that folder is read again. A source that stops
  // never ends, and one with a new name saves the record of another folder.
  readonly started: () => Promise<void>;
  readonly ended: (run: Pick<SourceRun, 'id' | 'summary' | 'refusedParts'>) => Promise<void>;
  // At the end of a run, when the list of what is still owed is up to date: the sources that ended leave the list of the
  // ones that are read again, but for the libraries and the channels that no run has read yet.
  readonly settle: () => Promise<void>;
};

// The folder of a source is in the one of its kind.
const SOURCE_DEPTH = 2;

const NOTHING_DONE: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

type Looked = { readonly again: ReadonlyArray<Reread>; readonly done: ReadonlyArray<RenewedState> };

type Renewed = Result<ReadonlyArray<RenewedState>, StepError>;

const isParted = ({ source }: Restart): boolean => source.kind === 'site' || source.kind === 'team';

const NEXT: Readonly<Partial<Record<string, string>>> = {
  site: ' If a library is missing afterwards, choose it again.',
  team: ' If a channel is missing afterwards, choose it again.',
  people: ' No update asks for the people by itself, so ask for them again.',
};

const lineOf = ({ source }: Restart, aside: string): string =>
  `The record of what was copied from ${sourceLabel(source)} was damaged. It is kept in ${aside}, and everything of this source is read again. ` +
  `A note that a prune deleted can come back, and a note of something deleted at the source since then stays.${NEXT[source.kind] ?? ''}`;

const namesIn = async (files: Files, path: string): Promise<Result<ReadonlyArray<string>, FilesError>> => {
  const listed = await files.listDirectoryNames(path);
  return listed.ok || listed.error.kind !== 'not-found' ? listed : ok([]);
};

// The report names each one, also when its source did not run or was stopped.
export const withRenewed = (ran: ReadonlyArray<SourceRun>, renewed: ReadonlyArray<RenewedState>): ReadonlyArray<SourceRun> => {
  const lines = new Map(renewed.map(({ id, line }) => [id, line]));
  const told = ran.map((run) => {
    const said = [lines.get(run.id), run.notes.putAside].filter((line) => line !== undefined);
    lines.delete(run.id);
    return said.length === 0 ? run : { ...run, notes: { ...run.notes, putAside: said.join('\n\n') } };
  });
  const others = renewed
    .filter(({ id }) => lines.has(id))
    .map(({ id, source, line }) => ({ id, kind: source.kind, source: sourceLabel(source), summary: NOTHING_DONE, notes: { ...NO_NOTES, putAside: line } }));
  return [...told, ...others];
};

// The folders that can hold the state of a source: one of a source that stands alone, and each below a category.
const sourceFolders = async ({ files, kbRoot, refusals }: Pick<RenewStatesDeps, 'files' | 'kbRoot' | 'refusals'>): Promise<Result<ReadonlyArray<string>, StepError>> => {
  const top = await namesIn(files, kbRoot);
  if (!top.ok) return err(refusedFolder(top.error));
  const foldersIn = async (category: string): Promise<ReadonlyArray<string>> => {
    const path = `${kbRoot}/${category}`;
    const names = await namesIn(files, path);
    if (names.ok) return names.value.map((name) => `${category}/${name}`);
    refusals.refuse(path, names.error);
    return [];
  };
  const below = await Promise.all(top.value.filter(isCategoryFolder).map(foldersIn));
  return ok([...top.value.filter((folder) => kindOfFolder(folder) !== undefined), ...below.flat()]);
};

const idOf = (whole: string | undefined, restart: Restart | undefined): Pick<Reread, 'id'> => {
  const id = restart === undefined ? whole : sourceKey(restart.source);
  return id === undefined ? {} : { id };
};

const sourceFolderOf = (folder: string): string => folder.split('/').slice(0, SOURCE_DEPTH).join('/');

// The folders of a source that still wait. All of it does while nobody knows which libraries or channels are missing.
const stillWaiting = (entry: ChosenSource | undefined, one: Reread): ReadonlyArray<Reread> => {
  if (entry === undefined || isDone(entry)) return [];
  if (owesItsList(entry)) return [one];
  const folder = sourceFolderOf(one.folder);
  return (entry.parts ?? []).map(({ name }) => ({ ...one, folder: `${folder}/${safeSegment(name)}` }));
};

// Run before any source reads. A state that is empty, cut off or no state at all is copied under the archive, byte for byte, and a new
// one without a record takes its place, so the source is read whole. Each step can be the last one of a run that is
// killed: the damaged state stays until its copy is there, and the next run begins again. One that does not say any more
// what it is the record of stays, empty, and the list of an update names it until the source is chosen again.
export const createRenewStates = ({ files, clock, kbRoot, chosen, repairs, rereads, refusals }: RenewStatesDeps): RenewStates => {
  // The folders that wait, with the time when their record was saved, and the ones that were read to their end in this run.
  let waiting: ReadonlyArray<Reread> = [];
  let saved: ReadonlyMap<string, string | undefined> = new Map();
  const over = new Set<string>();
  const timesNow = async (): Promise<ReadonlyMap<string, string | undefined>> => {
    const times = new Map<string, string | undefined>();
    for (const { folder } of waiting) {
      const state = await files.readText(`${kbRoot}/${sourceFolderOf(folder)}/${STATE_FILE_NAME}`);
      // One that the disk does not give is in no list, so it is taken for no other time.
      if (state.ok) times.set(folder, savedAt(state.value));
    }
    return times;
  };
  // Which libraries or channels were copied is in the lost record. Their folders still say it.
  const keepParts = async (folder: string, restart: Restart | undefined): Promise<Result<void, StepError>> => {
    if (restart === undefined || !isParted(restart)) return ok(undefined);
    const held = await chosen.load();
    if (!held.ok) return held;
    const wanted = await namesIn(files, `${kbRoot}/${folder}`);
    if (!wanted.ok) return err(refusedFolder(wanted.error));
    return chosen.save(withSource(held.value, { ...restart.source, ...(wanted.value.length === 0 ? {} : { wanted: wanted.value }) }));
  };
  const copyAside = async (path: string): Promise<Result<string, StepError>> => {
    const bytes = await files.readBytes(path);
    const copy = await placeAside({ files, clock, kbRoot }, path);
    const kept = bytes.ok ? await files.writeBytes(copy, bytes.value) : bytes;
    return kept.ok
      ? ok(copy.slice(kbRoot.length + 1))
      : err({ step: 'renewState', cause: kept.error.kind, message: `${path} is damaged, and no copy of it could be made: ${kept.error.message}` });
  };
  const renew = async (folder: string, path: string, text: string, restart: Restart | undefined): Promise<Renewed> => {
    if (restart === undefined && text === '') return ok([]);
    const parts = await keepParts(folder, restart);
    if (!parts.ok) return parts;
    const copy = await copyAside(path);
    if (!copy.ok) return copy;
    const written = await files.writeText(path, restart?.state ?? '');
    if (restart === undefined || !written.ok) return ok([]);
    return ok([{ id: sourceKey(restart.source), source: restart.source, line: lineOf(restart, copy.value) }]);
  };
  // Each look can add a folder to the ones that are read again, on the disk before anything of it changes.
  const look = async (folder: string, before: ReadonlyArray<Reread>): Promise<Result<Looked, StepError>> => {
    const path = `${kbRoot}/${folder}/${STATE_FILE_NAME}`;
    const leave = (error: FilesError): Result<Looked, StepError> => {
      if (error.kind !== 'not-found') refusals.refuse(path, error);
      return ok({ again: before, done: [] });
    };
    const text = await files.readText(path);
    if (!text.ok) return leave(text.error);
    const whole = recordedId(text.value);
    const said = whole === undefined ? await restartAt(files, kbRoot, folder, text.value) : ok(undefined);
    if (!said.ok) return leave(said.error);
    const restart = said.value;
    const isListed = whole === undefined || before.some((one) => one.folder === folder);
    const again = isListed ? withReread(before, { folder, ...idOf(whole, restart) }) : before;
    const kept = JSON.stringify(again) === JSON.stringify(before) ? ok(undefined) : await rereads.save(again);
    if (!kept.ok) return kept;
    const renewed = whole === undefined ? await renew(folder, path, text.value, restart) : ok([]);
    return renewed.ok ? ok({ again, done: renewed.value }) : renewed;
  };
  return {
    renew: async () => {
      refusals.start();
      over.clear();
      const held = await rereads.load();
      if (!held.ok) return held;
      const folders = await sourceFolders({ files, kbRoot, refusals });
      if (!folders.ok) return folders;
      let again = held.value;
      const done: RenewedState[] = [];
      for (const folder of folders.value) {
        const one = await look(folder, again);
        if (!one.ok) return one;
        again = one.value.again;
        done.push(...one.value.done);
      }
      waiting = again;
      for (const { folder } of again) repairs.rereads(`${kbRoot}/${folder}`, folder.split('/').length > SOURCE_DEPTH);
      return ok(done);
    },
    started: async () => {
      saved = await timesNow();
    },
    ended: async ({ id, summary, refusedParts = [] }) => {
      if (summary.failed + refusedParts.length > 0) return;
      const now = await timesNow();
      const isRead = ({ folder }: Reread): boolean => saved.has(folder) && now.get(folder) !== undefined && now.get(folder) !== saved.get(folder);
      for (const one of waiting) if (one.id === id && isRead(one)) over.add(one.folder);
    },
    settle: async () => {
      const held = await rereads.load();
      if (!held.ok || over.size === 0) return;
      const owed = await chosen.load();
      if (!owed.ok) return;
      const left = held.value.flatMap((one) => (over.has(one.folder) ? stillWaiting(sourceOfKey(owed.value, one.id ?? ''), one) : [one]));
      await rereads.save(left.filter(({ folder }, at) => left.findIndex((other) => other.folder === folder) === at));
    },
  };
};
