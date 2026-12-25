import { serializeChatsState } from '../domain/chat-state.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import { chatsAskedAgain, threadsAskedAgain } from '../domain/cut-files.ts';
import { parseGroupState, serializeGroupState } from '../domain/group-state.ts';
import { parseMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { FileStores, ThreadRecord } from '../domain/mail-state.ts';
import { CARRIED_MENDED, CUT_ASKED, mendedRemark } from '../domain/mended-notes.ts';
import type { CarriedMark } from '../domain/mended-notes.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { readableChats } from './bring-pictures.ts';
import { countRepairedCards, findCutCards } from './find-cut-cards.ts';
import { mendCarried, unmended } from './mend-carried.ts';
import type { MendCarriedDeps, Mended } from './mend-carried.ts';
import type { RunFiles } from './record-rows.ts';
import type { SourceRun } from './sync-site.ts';

export type MendSourcesDeps = MendCarriedDeps & { readonly kbRoot: string };

type Kept<S> = {
  readonly parse: (raw: unknown) => Result<S, unknown>;
  readonly serialize: (state: S) => string;
  readonly filesOf: (state: S) => ReadonlyArray<string>;
  readonly askedAgain: (state: S, cards: ReadonlySet<string>) => S;
};

// `later` counts, after the sync, the files that it asked for again and that are better now.
export type MendedFirst = Mended & { readonly later?: () => Promise<number> };

const NOTHING: MendedFirst = { mended: 0, refused: [] };

type Pass<S> = { readonly state: S; readonly done: MendedFirst };

const carriedPass = async <S extends CarriedMark>(deps: MendSourcesDeps, state: S, kept: Kept<S>): Promise<Pass<S>> => {
  if (state.carriedMended === true) return { state, done: NOTHING };
  const done = await mendCarried(deps, kept.filesOf(state));
  return { state: done.refused.length > 0 ? state : { ...state, ...CARRIED_MENDED }, done };
};

// The state of a source, when there is one that can be read.
const stateAt = async <S>(deps: MendSourcesDeps, path: string, kept: Kept<S>): Promise<S | undefined> => {
  const text = await deps.files.readText(path);
  const raw = text.ok ? parseJson(text.value) : undefined;
  const state = raw?.ok === true ? kept.parse(raw.value) : undefined;
  return state?.ok === true ? state.value : undefined;
};

// What the disk cannot make whole is asked for by the sync that follows, one time.
const cutPass = async <S extends CarriedMark>(deps: MendSourcesDeps, path: string, { state, done }: Pass<S>, kept: Kept<S>): Promise<Pass<S>> => {
  if (state.cutAsked === true) return { state, done };
  const before = kept.filesOf(state);
  const cards = await findCutCards(deps.files, before);
  const marked = { ...state, ...CUT_ASKED };
  if (cards.size === 0) return { state: marked, done };
  const later = async (): Promise<number> => {
    const synced = await stateAt(deps, path, kept);
    return countRepairedCards(deps.files, cards, { before, now: synced === undefined ? before : kept.filesOf(synced) });
  };
  return { state: kept.askedAgain(marked, new Set(cards.keys())), done: { ...done, later } };
};

// One time for a source, before its sync, and again while the disk refuses a note. A source with no state, or with
// one that cannot be read, is left to its sync.
const mend = async <S extends CarriedMark>(deps: MendSourcesDeps, path: string, kept: Kept<S>): Promise<MendedFirst> => {
  const state = await stateAt(deps, path, kept);
  if (state === undefined) return NOTHING;
  const { state: next, done } = await cutPass(deps, path, await carriedPass(deps, state, kept), kept);
  if (next === state) return done;
  const saved = await deps.files.writeText(path, kept.serialize(next));
  if (!saved.ok) deps.logger.warn('mend.unsaved', { path, cause: saved.error.kind });
  return done;
};

// A state of an older version names the files of a thread in its stores only.
const filesOfThreads = (state: FileStores & { readonly threads: Readonly<Record<string, ThreadRecord>> }): ReadonlyArray<string> => [
  ...Object.values(state.threads).flatMap((thread) => thread.files ?? []),
  ...Object.values(state.attachments).flatMap((record) => record.paths),
  ...Object.values(state.linked).flatMap((record) => record.paths),
];

const filesOfDays = (state: ChatsState): ReadonlyArray<string> => Object.values(state.chats).flatMap((chat) => Object.values(chat.days).flatMap((day) => day.held ?? []));

export type MendSources = {
  readonly mailbox: (statePath: string) => Promise<MendedFirst>;
  readonly group: (statePath: string) => Promise<MendedFirst>;
  readonly chats: (statePath: string) => Promise<MendedFirst>;
};

export const createMendSources = (deps: MendSourcesDeps): MendSources => ({
  mailbox: async (path) => mend(deps, path, { parse: parseMailboxState, serialize: serializeMailboxState, filesOf: filesOfThreads, askedAgain: threadsAskedAgain }),
  group: async (path) => mend(deps, path, { parse: parseGroupState, serialize: serializeGroupState, filesOf: filesOfThreads, askedAgain: threadsAskedAgain }),
  chats: async (path) => mend(deps, path, { parse: readableChats, serialize: serializeChatsState, filesOf: filesOfDays, askedAgain: chatsAskedAgain }),
});

export type SyncMendedDeps<I, E> = {
  readonly kbRoot: string;
  readonly mendFirst: (input: I) => Promise<MendedFirst>;
  readonly sync: (input: I) => Promise<Result<SourceRun, E>>;
};

// A sync with the mails that its files carried made whole first, their number and that of the files it asked for again
// in the line under its counts, and each note that the disk refused named as failed. A dry run writes nothing.
export const createSyncMended =
  <I extends Pick<RunFiles, 'beforeStop'> & { readonly dryRun: boolean }, E>(deps: SyncMendedDeps<I, E>) =>
  async (input: I): Promise<Result<SourceRun, E>> => {
    if (input.dryRun) return deps.sync(input);
    const { mended, refused, later } = await deps.mendFirst(input);
    const failed = unmended(deps.kbRoot, refused);
    const wholeNow = async (): Promise<number> => mended + (later === undefined ? 0 : await later());
    input.beforeStop?.({ mended: wholeNow, notes: { failed } });
    const done = await deps.sync(input);
    if (!done.ok) return done;
    const whole = await wholeNow();
    const { summary, notes, source, remark } = done.value;
    const lines = [remark, mendedRemark(whole, source)].filter((line) => line !== undefined);
    return ok({
      ...done.value,
      ...(lines.length === 0 ? {} : { remark: lines.join('\n') }),
      summary: { ...summary, failed: summary.failed + refused.length },
      notes: { ...notes, failed: [...notes.failed, ...failed] },
    });
  };
