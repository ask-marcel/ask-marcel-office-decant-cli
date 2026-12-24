import { serializeChatsState } from '../domain/chat-state.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import { parseGroupState, serializeGroupState } from '../domain/group-state.ts';
import { parseMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { FileStores, ThreadRecord } from '../domain/mail-state.ts';
import { CARRIED_MENDED, mendedRemark } from '../domain/mended-notes.ts';
import type { CarriedMark } from '../domain/mended-notes.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { readableChats } from './bring-pictures.ts';
import { mendCarried, unmended } from './mend-carried.ts';
import type { MendCarriedDeps, Mended } from './mend-carried.ts';
import type { SourceRun } from './sync-site.ts';

export type MendSourcesDeps = MendCarriedDeps & { readonly kbRoot: string };

type Kept<S> = {
  readonly parse: (raw: unknown) => Result<S, unknown>;
  readonly serialize: (state: S) => string;
  readonly filesOf: (state: S) => ReadonlyArray<string>;
};

const NOTHING: Mended = { mended: 0, refused: [] };

// One time for a source, before its sync, and again while the disk refuses a note. A source with no state, or with
// one that cannot be read, is left to its sync.
const mend = async <S extends CarriedMark>(deps: MendSourcesDeps, path: string, kept: Kept<S>): Promise<Mended> => {
  const text = await deps.files.readText(path);
  const raw = text.ok ? parseJson(text.value) : undefined;
  const state = raw?.ok === true ? kept.parse(raw.value) : undefined;
  if (state?.ok !== true || state.value.carriedMended === true) return NOTHING;
  const done = await mendCarried(deps, kept.filesOf(state.value));
  if (done.refused.length > 0) return done;
  const saved = await deps.files.writeText(path, kept.serialize({ ...state.value, ...CARRIED_MENDED }));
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
  readonly mailbox: (statePath: string) => Promise<Mended>;
  readonly group: (statePath: string) => Promise<Mended>;
  readonly chats: (statePath: string) => Promise<Mended>;
};

export const createMendSources = (deps: MendSourcesDeps): MendSources => ({
  mailbox: async (path) => mend(deps, path, { parse: parseMailboxState, serialize: serializeMailboxState, filesOf: filesOfThreads }),
  group: async (path) => mend(deps, path, { parse: parseGroupState, serialize: serializeGroupState, filesOf: filesOfThreads }),
  chats: async (path) => mend(deps, path, { parse: readableChats, serialize: serializeChatsState, filesOf: filesOfDays }),
});

export type SyncMendedDeps<I, E> = {
  readonly kbRoot: string;
  readonly mendFirst: (input: I) => Promise<Mended>;
  readonly sync: (input: I) => Promise<Result<SourceRun, E>>;
};

// A sync with the mails that its files carried made whole first, their number in the line under its counts, and each
// note that the disk refused named as failed. A dry run writes nothing.
export const createSyncMended =
  <I extends { readonly dryRun: boolean }, E>(deps: SyncMendedDeps<I, E>) =>
  async (input: I): Promise<Result<SourceRun, E>> => {
    if (input.dryRun) return deps.sync(input);
    const { mended, refused } = await deps.mendFirst(input);
    const done = await deps.sync(input);
    if (!done.ok) return done;
    const { summary, notes, source, remark } = done.value;
    const lines = [remark, mendedRemark(mended, source)].filter((line) => line !== undefined);
    return ok({
      ...done.value,
      ...(lines.length === 0 ? {} : { remark: lines.join('\n') }),
      summary: { ...summary, failed: summary.failed + refused.length },
      notes: { ...notes, failed: [...notes.failed, ...unmended(deps.kbRoot, refused)] },
    });
  };
