import { serializeChatsState } from '../domain/chat-state.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import { chatsAskedAgain, chatsGivenUp, threadsAskedAgain } from '../domain/cut-files.ts';
import { parseGroupState, serializeGroupState } from '../domain/group-state.ts';
import { filesOfThread, olderForm, parseMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { FileStores, ThreadRecord } from '../domain/mail-state.ts';
import { CARRIED_MENDED, CUT_ASKED, mendedRemark } from '../domain/mended-notes.ts';
import type { CarriedMark } from '../domain/mended-notes.ts';
import { relativeTo } from '../domain/index-page.ts';
import type { ReportEntry } from '../domain/report.ts';
import { safeTextsIn } from '../domain/repair-mark.ts';
import type { SafeText } from '../domain/repair-mark.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { readableChats } from './bring-pictures.ts';
import { countRepairedCards, findCutCards, notesToRepair } from './find-cut-cards.ts';
import { knownReasons } from './known-reasons.ts';
import type { CutCards } from './find-cut-cards.ts';
import { mendCarried, mendPages, unmended, wrongPages } from './mend-carried.ts';
import type { MendCarriedDeps, Mended, WrongPage } from './mend-carried.ts';
import type { RunFiles } from './record-rows.ts';
import type { StepError } from './ports/step-error.ts';
import { saveStateWith } from './paced-states.ts';
import type { SavesState } from './paced-states.ts';
import { refusedState } from './state-file.ts';
import type { SourceRun } from './sync-site.ts';

// `saveState` saves at once: the sync that follows writes notes on the word of it.
export type MendSourcesDeps = MendCarriedDeps & SavesState & { readonly kbRoot: string };

// What the sync that follows writes again: `whole` with all its files, and of `tried`, which failed
// before, only the cards that lack a part.
type Owed = { readonly whole: ReadonlyArray<string>; readonly tried: ReadonlyArray<string>; readonly safe: ReadonlyArray<SafeText> };

type Kept<S> = {
  readonly parse: (raw: unknown) => Result<S, unknown>;
  readonly serialize: (state: S) => string;
  readonly filesOf: (state: S) => ReadonlyArray<string>;
  readonly askedAgain: (state: S, cards: ReadonlySet<string>) => S;
  readonly owed: (state: S, root: string) => Owed;
  // What version 0.3.0 gave up and the sync asks for again, marked one time.
  readonly givenUp?: (state: S) => S;
};

// `later` counts, after the sync or when it stops, the files that it asked for again and that are better now. `pagesLeft`
// makes after a sync that ended what it did not bring, and names the notes that the disk refused then. `unsaved` is the
// state that the disk did not take: the sync that follows reads the one before, so what it asks for waits for the next run.
// `stopped` is why the source does not run at all.
export type MendedFirst<E = StepError> = Mended & {
  readonly stopped?: E;
  readonly unsaved?: ReportEntry;
  readonly later?: () => Promise<number>;
  readonly pagesLeft?: () => Promise<Mended>;
};

const NOTHING: MendedFirst = { mended: 0, refused: [] };

// `pages` are the notes of a saved mail with wrong letters. The sync that follows reads the mail again, and what it does
// not bring is made from the disk after it, so the mark waits for that.
type Pass<S> = { readonly state: S; readonly done: Mended; readonly pages: ReadonlyArray<WrongPage> };

const carriedPass = async <S extends CarriedMark>(deps: MendSourcesDeps, state: S, kept: Kept<S>): Promise<Pass<S>> => {
  if (state.carriedMended === true) return { state, done: NOTHING, pages: [] };
  const done = await mendCarried(deps, kept.filesOf(state));
  const pages = await wrongPages(deps.files, kept.filesOf(state));
  return { state: done.refused.length > 0 || pages.length > 0 ? state : { ...state, ...CARRIED_MENDED }, done, pages };
};

// The state of a source, when there is one that this version knows.
const stateAt = async <S>(deps: MendSourcesDeps, path: string, kept: Kept<S>): Promise<Result<S | undefined, StepError>> => {
  const text = await deps.files.readText(path);
  if (!text.ok) return text.error.kind === 'not-found' ? ok(undefined) : err(refusedState(text.error));
  const raw = parseJson(text.value);
  const state = raw.ok ? kept.parse(raw.value) : raw;
  return ok(state.ok ? state.value : undefined);
};

// The one that the sync wrote. The mark of a repair waits for the next run when the disk does not give it.
const syncedAt = async <S>(deps: MendSourcesDeps, path: string, kept: Kept<S>): Promise<S | undefined> => {
  const state = await stateAt(deps, path, kept);
  return state.ok ? state.value : undefined;
};

// Tried two times: another program often holds a file for a moment only, and a repair that waits brings what it asks for
// one run later.
const save = async <S>(deps: MendSourcesDeps, path: string, kept: Kept<S>, state: S): Promise<ReportEntry | undefined> => {
  const text = kept.serialize(state);
  const first = await saveStateWith(deps, path, () => text);
  const saved = first.ok ? first : await saveStateWith(deps, path, () => text);
  if (saved.ok) return undefined;
  deps.logger.warn('mend.unsaved', { path, cause: saved.error.kind });
  const reason = `the one-time repair of its older files could not be saved, and the next run does what is left of it: ${saved.error.kind}: ${saved.error.message}`;
  return { path: relativeTo(deps.kbRoot, path), reason };
};

// The pages that the sync did not bring, from the disk. A run that stops before this does it in the next one, and so does
// one whose disk refuses a note.
const pagesPass = async <S extends CarriedMark>(deps: MendSourcesDeps, path: string, kept: Kept<S>, { done, pages }: Pass<S>, synced: S | undefined): Promise<Mended> => {
  if (pages.length === 0) return NOTHING;
  const read = await mendPages(deps, pages);
  if (synced !== undefined && done.refused.length === 0 && read.refused.length === 0) await save(deps, path, kept, { ...synced, ...CARRIED_MENDED });
  return read;
};

// What the disk cannot make whole is asked for by the sync that follows, one time.
const cutPass = async <S extends CarriedMark>(deps: MendSourcesDeps, path: string, pass: Pass<S>, kept: Kept<S>): Promise<{ readonly state: S; readonly done: MendedFirst }> => {
  const { state, done, pages } = pass;
  const before = kept.filesOf(state);
  const cards: CutCards = state.cutAsked === true ? new Map() : await findCutCards(deps.files, before);
  const marked = state.cutAsked === true ? state : { ...(kept.givenUp?.(state) ?? state), ...CUT_ASKED };
  if (cards.size === 0 && pages.length === 0) return { state: marked, done };
  const later = async (): Promise<number> => {
    const synced = await syncedAt(deps, path, kept);
    return countRepairedCards(deps.files, cards, { before, now: synced === undefined ? before : kept.filesOf(synced) });
  };
  const pagesLeft = async (): Promise<Mended> => pagesPass(deps, path, kept, pass, await syncedAt(deps, path, kept));
  return { state: cards.size === 0 ? marked : kept.askedAgain(marked, new Set(cards.keys())), done: { ...done, later, pagesLeft } };
};

// One time for a source, before its sync, and again while the disk refuses a note. A source with no state, or with
// one that this version does not know, is left to its sync. One whose state the disk refuses is stopped: a sync that reads
// it a moment later would write old notes again, and nobody named them, so the words of a person in them would be lost.
const mend = async <S extends CarriedMark>(deps: MendSourcesDeps, path: string, kept: Kept<S>): Promise<MendedFirst> => {
  const held = await stateAt(deps, path, kept);
  if (!held.ok) return { ...NOTHING, stopped: held.error };
  const state = held.value;
  if (state === undefined) return NOTHING;
  const { state: next, done } = await cutPass(deps, path, await carriedPass(deps, state, kept), kept);
  const unsaved = next === state ? undefined : await save(deps, path, kept, next);
  const root = path.slice(0, path.lastIndexOf('/'));
  // Also when it was not saved: the sync can write one of these for another reason, and a note that is not named is not
  // looked through for the words of a person.
  const { whole, tried, safe } = kept.owed(next, root);
  const named = [...whole, ...(await notesToRepair(deps.files, tried))];
  deps.repairs?.name(named, await knownReasons(deps.files, root, named), safe);
  return unsaved === undefined ? done : { ...done, unsaved };
};

// A state of an older version names the files of a thread in its stores only.
const filesOfThreads = (state: FileStores & { readonly threads: Readonly<Record<string, ThreadRecord>> }): ReadonlyArray<string> => [
  ...Object.values(state.threads).flatMap((thread) => thread.files ?? []),
  ...Object.values(state.attachments).flatMap((record) => record.paths),
  ...Object.values(state.linked).flatMap((record) => record.paths),
];

type Threads = { readonly threads: Readonly<Record<string, ThreadRecord>>; readonly retry: Readonly<Record<string, unknown>> };

const owedThreads = ({ threads, retry }: Threads, root: string): Owed => {
  const isWhole = (thread: ThreadRecord): boolean => olderForm(thread) || thread.again !== undefined;
  const all = Object.entries(threads);
  return {
    whole: all.flatMap(([, thread]) => (isWhole(thread) ? filesOfThread(root, thread) : [])),
    tried: all.flatMap(([id, thread]) => (isWhole(thread) || retry[id] === undefined ? [] : filesOfThread(root, thread))),
    safe: safeTextsIn(Object.values(threads)),
  };
};

const owedDays = (state: ChatsState): Owed => {
  const days = Object.values(state.chats).flatMap((chat) => Object.values(chat.days));
  return {
    whole: days.flatMap((day) => (day.again === undefined ? [] : [day.file, ...(day.held ?? [])])),
    tried: days.flatMap((day) => (day.hash === '' && day.again === undefined ? (day.held ?? []) : [])),
    safe: safeTextsIn(days),
  };
};

const filesOfDays = (state: ChatsState): ReadonlyArray<string> => Object.values(state.chats).flatMap((chat) => Object.values(chat.days).flatMap((day) => day.held ?? []));

export type MendSources = {
  readonly mailbox: (statePath: string) => Promise<MendedFirst>;
  readonly group: (statePath: string) => Promise<MendedFirst>;
  readonly chats: (statePath: string) => Promise<MendedFirst>;
};

export const createMendSources = (deps: MendSourcesDeps): MendSources => ({
  mailbox: async (path) =>
    mend(deps, path, { parse: parseMailboxState, serialize: serializeMailboxState, filesOf: filesOfThreads, askedAgain: threadsAskedAgain, owed: owedThreads }),
  group: async (path) => mend(deps, path, { parse: parseGroupState, serialize: serializeGroupState, filesOf: filesOfThreads, askedAgain: threadsAskedAgain, owed: owedThreads }),
  chats: async (path) =>
    mend(deps, path, { parse: readableChats, serialize: serializeChatsState, filesOf: filesOfDays, askedAgain: chatsAskedAgain, owed: owedDays, givenUp: chatsGivenUp }),
});

export type SyncMendedDeps<I, E> = {
  readonly kbRoot: string;
  readonly mendFirst: (input: I) => Promise<MendedFirst<E>>;
  readonly sync: (input: I) => Promise<Result<SourceRun, E>>;
};

// A sync with the mails that its files carried made whole first, their number and that of the files it asked for again
// in the line under its counts, and each note or state that the disk refused named as failed. A dry run writes nothing.
export const createSyncMended =
  <I extends Pick<RunFiles, 'beforeStop'> & { readonly dryRun: boolean }, E>(deps: SyncMendedDeps<I, E>) =>
  async (input: I): Promise<Result<SourceRun, E>> => {
    if (input.dryRun) return deps.sync(input);
    const { mended, refused, stopped, unsaved, later, pagesLeft } = await deps.mendFirst(input);
    if (stopped !== undefined) return err(stopped);
    const failed = [...unmended(deps.kbRoot, refused), ...(unsaved === undefined ? [] : [unsaved])];
    const wholeNow = async (): Promise<number> => mended + (later === undefined ? 0 : await later());
    input.beforeStop?.({ mended: wholeNow, notes: { failed } });
    const done = await deps.sync(input);
    if (!done.ok) return done;
    const whole = await wholeNow();
    const read = (await pagesLeft?.()) ?? NOTHING;
    const { summary, notes, source, remark } = done.value;
    const lines = [remark, mendedRemark(whole + read.mended, source)].filter((line) => line !== undefined);
    return ok({
      ...done.value,
      ...(lines.length === 0 ? {} : { remark: lines.join('\n') }),
      summary: { ...summary, failed: summary.failed + failed.length + read.refused.length },
      notes: { ...notes, failed: [...notes.failed, ...failed, ...unmended(deps.kbRoot, read.refused)] },
    });
  };
