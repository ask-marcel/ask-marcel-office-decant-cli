import { inTurn, stillWaiting } from '../domain/ask-first.ts';
import { isExcludedFolder, syncableFolders } from '../domain/mail-folder.ts';
import type { MailFolder } from '../domain/mail-folder.ts';
import type { MailboxState } from '../domain/mail-state.ts';
import type { ReportEntry } from '../domain/report.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import { createBusyStreak } from './busy-streak.ts';
import type { Logger } from './ports/logger.ts';
import type { MailReader, MailReaderError } from './ports/mail-reader.ts';

type TreeDeps = { readonly reader: MailReader; readonly logger: Logger };

// Every folder that holds correspondence, including the ones nested inside another, and the top-level
// ones the sweep passes over. Those are named and never read: a conversation can hold a message in
// the outbox all the same, and the listing that named it is already in hand.
// `parents` gives the folder that each nested one sits in, by id. `unlisted` holds the folders of the sweep
// that no list of this run named, while one was refused: an earlier run knew them. `waiting` holds the
// folders whose list was not asked for.
export type FolderTree = {
  readonly swept: ReadonlyArray<MailFolder>;
  readonly unswept: ReadonlyArray<MailFolder>;
  readonly parents: Readonly<Record<string, string>>;
  readonly unlisted: ReadonlySet<string>;
  readonly refused: ReadonlyArray<ReportEntry>;
  readonly waiting: ReadonlyArray<string>;
};

const insideRefused = (folder: string, reason: string): ReportEntry => ({
  path: `folder ${folder}`,
  reason: `the folders inside it were not listed, and the next run asks again: ${reason}`,
});

type Walk = {
  readonly found: ReadonlyArray<MailFolder>;
  readonly parents: Readonly<Record<string, string>>;
  readonly refused: ReadonlyArray<ReportEntry>;
  readonly passed: ReadonlyArray<string>;
};

// A folder whose list is refused costs only what is new inside it. A sign-in that ended costs the mailbox.
const walked = async (deps: TreeDeps, top: ReadonlyArray<MailFolder>, waiting: ReadonlyArray<string>): Promise<Result<Walk, MailReaderError>> => {
  const streak = createBusyStreak();
  const [found, refused, passed]: [MailFolder[], ReportEntry[], string[]] = [[], [], []];
  const parents: Record<string, string> = {};
  let queue = inTurn(syncableFolders(top), waiting);
  for (let folder = queue[0]; folder !== undefined; folder = queue[0]) {
    queue = queue.slice(1);
    found.push(folder);
    if (folder.childCount === 0) continue;
    const over = streak.over();
    if (over !== undefined) {
      passed.push(folder.id);
      refused.push(insideRefused(folder.name, over.message));
      continue;
    }
    const children = await deps.reader.listChildFolders(folder.id);
    if (!children.ok && children.error.kind === 'auth') return children;
    streak.heard(children.ok ? undefined : children.error);
    if (!children.ok) {
      deps.logger.warn('mail.folders-refused', { folderId: folder.id, cause: children.error.kind });
      refused.push(insideRefused(folder.name, children.error.message));
      continue;
    }
    for (const child of children.value) parents[child.id] = folder.id;
    queue = inTurn([...queue, ...syncableFolders(children.value)], waiting);
  }
  return ok({ found, parents, refused, passed });
};

// The folders an earlier run read and this one did not find: while a list is refused they can still be
// there, so their mail is asked for by their ids.
const knownBefore = (state: MailboxState, there: ReadonlyArray<MailFolder>): ReadonlyArray<MailFolder> => {
  const ids = new Set(there.map(({ id }) => id));
  return Object.entries(state.folders).flatMap(([id, { name }]) => (ids.has(id) ? [] : [{ id, name, childCount: 0, itemCount: 0 }]));
};

export const folderTree = async (deps: TreeDeps, state: MailboxState): Promise<Result<FolderTree, MailReaderError>> => {
  const top = await deps.reader.listFolders();
  if (!top.ok) return top;
  const waiting = state.askFirst?.inside ?? [];
  const walk = await walked(deps, top.value, waiting);
  if (!walk.ok) return walk;
  const { found, parents, refused, passed } = walk.value;
  const known = refused.length === 0 ? [] : knownBefore(state, [...top.value, ...found]);
  return ok({
    swept: [...found, ...known],
    unswept: top.value.filter((folder) => isExcludedFolder(folder.name)),
    parents,
    unlisted: new Set(known.map(({ id }) => id)),
    refused,
    waiting: stillWaiting(waiting, found, passed, refused.length > 0),
  });
};
