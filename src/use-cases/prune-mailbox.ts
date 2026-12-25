import type { MailboxState } from '../domain/mail-state.ts';
import { filesOf, parseMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import { mailUnits, unusedPictures, withoutThreads } from '../domain/prune-mail.ts';
import type { PruneUnit } from '../domain/prune-mail.ts';
import type { KeptReach } from '../domain/prune-mark.ts';
import { withPruneMark, withReachNoted } from '../domain/prune-mark.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { foldersOf } from '../domain/folder-owner.ts';
import type { FiledKind } from '../domain/folder-owner.ts';
import type { SyncedSource } from '../domain/sync-state.ts';
import { heldFolder } from './folder-owner.ts';
import type { OwnerOf } from './folder-owner.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { StepError } from './ports/step-error.ts';
import type { SourcePrune } from './prune-steps.ts';
import { MAIL_STATE_FILE, writeMailIndexes } from './sync-mailbox.ts';

export type SourcePruneDeps = {
  readonly files: Files;
  readonly logger: Logger;
  readonly kbRoot: string;
  readonly timezone: string;
  // The first day that is kept now, noted in each state that the prune marks. Absent when none is kept.
  readonly reach?: KeptReach;
  readonly ownerOf?: OwnerOf;
};

// The folder of a source of the list: by its name, or its second one when another source has the name.
export const rootHeld = async (deps: SourcePruneDeps, { id, name }: Pick<SyncedSource, 'id' | 'name'>, kind: FiledKind): Promise<string> => {
  const folders = foldersOf({ kind, id, name });
  return `${deps.kbRoot}/${(await heldFolder(deps, { kind, id, name }, folders)) ?? folders.plain}`;
};

// The state of a source as a prune reads it: none when there is no file, and nothing to prune when the
// file does not read, since a state written over from a guess would lose what the source holds.
export const readState = async <S>(deps: SourcePruneDeps, path: string, parse: (raw: unknown) => Result<S, { readonly message: string }>): Promise<S | undefined> => {
  const text = await deps.files.readText(path);
  if (!text.ok) {
    if (text.error.kind !== 'not-found') deps.logger.warn('prune.state-unusable', { path, cause: text.error.kind });
    return undefined;
  }
  const raw = parseJson(text.value);
  const state = raw.ok ? parse(raw.value) : raw;
  if (state.ok) return state.value;
  deps.logger.warn('prune.state-unusable', { path, cause: state.error.message });
  return undefined;
};

export const saveState = async (files: Files, path: string, text: string): Promise<Result<void, StepError>> => {
  const written = await files.writeText(path, text);
  return written.ok ? ok(undefined) : err({ step: 'savePruneState', cause: written.error.kind, message: written.error.message });
};

const heldBy = (state: MailboxState, root: string): ReadonlySet<string> =>
  new Set(Object.values(state.threads).flatMap((record) => [`${root}/${record.file}`, ...filesOf(record), ...record.inlineImages]));

const threadIdsOf = (pruned: ReadonlyArray<PruneUnit>): ReadonlyArray<string> => pruned.map((unit) => unit.row.key);

// The mailbox, when the knowledge base holds one.
export const mailboxPrunes = async (deps: SourcePruneDeps, keepFolders: ReadonlyArray<string>, limit: string): Promise<ReadonlyArray<SourcePrune>> => {
  const root = `${deps.kbRoot}/Mailbox`;
  const path = `${root}/${MAIL_STATE_FILE}`;
  const loaded = await readState(deps, path, parseMailboxState);
  if (loaded === undefined) return [];
  let current = loaded;
  return [
    {
      name: 'Mailbox',
      root,
      units: mailUnits(loaded, root, keepFolders),
      owed: loaded.pruneOwed ?? [],
      holds: (file) => heldBy(current, root).has(file),
      extra: (pruned) => {
        const ids = threadIdsOf(pruned);
        const records = Object.entries(current.threads).flatMap(([threadId, record]) => (ids.includes(threadId) ? [record] : []));
        return unusedPictures(withoutThreads(current, ids), records);
      },
      commit: async (pruned, owed) => {
        current = withPruneMark(withReachNoted(withoutThreads(current, threadIdsOf(pruned)), { [current.source.id]: current.since }, deps.reach), limit, owed);
        return saveState(deps.files, path, serializeMailboxState(current));
      },
      indexes: async () => writeMailIndexes(deps, current),
    },
  ];
};
