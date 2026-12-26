import { extensionOf } from '../domain/conversion-plan.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import { noteOf } from '../domain/file-change.ts';
import { withoutFrontMatter } from '../domain/front-matter.ts';
import { oldLosses } from '../domain/library-hints.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { Unread } from '../domain/retry-ledger.ts';
import { isBusyKind } from '../domain/retry-policy.ts';
import { holdsRawHtml } from '../domain/saved-mail.ts';
import type { DriveState } from '../domain/site-state.ts';
import { hasWrongLetters } from '../domain/wrong-letters.ts';
import { peekAt } from './peek-at.ts';
import { notFound } from './graph-status.ts';
import type { DriveReader, DriveReaderError } from './ports/drive-reader.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';

// The kinds whose original no older version kept beside the note, so only the library has the part left out.
const KINDS: ReadonlySet<string | undefined> = new Set(['csv', 'eml', 'htm', 'html', 'msg']);

// Version 0.3.0 also lost each text file that a saved mail carried, and its note does not show that, so every saved mail
// is converted once more.
const LOST_FILES = 'eml';

const MAILS: ReadonlySet<string | undefined> = new Set(['eml', 'msg']);

const isToMend = (path: string, note: string): boolean =>
  oldLosses(note).length > 0 || (MAILS.has(extensionOf(path)) && holdsRawHtml(withoutFrontMatter(note))) || hasWrongLetters(path, note);

// The documents whose note lacks a part that version 0.3.0 left out, a big table or the quoted earlier mails,
// holds a mail as raw HTML, or was read in the wrong character set. Looked for one time, on the disk. A note that the disk does not give now counts as one,
// since nobody can tell.
const lookFor = async (files: Pick<Files, 'readText'>, known: DriveState): Promise<ReadonlyArray<string>> => {
  const found: string[] = [];
  for (const [id, entry] of Object.entries(known.items)) {
    const note = noteOf(entry.outputs);
    if (note === undefined || !KINDS.has(extensionOf(entry.path))) continue;
    const text = await peekAt(files, note);
    if (text.ok ? extensionOf(entry.path) === LOST_FILES || isToMend(entry.path, text.value) : text.error.kind !== 'not-found') found.push(id);
  }
  return found;
};

export const lackingNotes = async (files: Pick<Files, 'readText'>, known: DriveState): Promise<ReadonlyArray<string>> =>
  known.lacking?.filter((id) => known.items[id] !== undefined) ?? lookFor(files, known);

const outputsOf = (known: DriveState | undefined, id: string): ReadonlyArray<string> => known?.items[id]?.outputs ?? [];

const pathOf = (known: DriveState | undefined, id: string): string => known?.items[id]?.path ?? '';

const noteIn = async (files: Pick<Files, 'readText'>, known: DriveState | undefined, id: string): Promise<string | undefined> => {
  const note = noteOf(outputsOf(known, id));
  const text = note === undefined ? undefined : await peekAt(files, note);
  return text?.ok === true ? text.value : undefined;
};

// The documents to convert once more whose note shows that it lacks a part. Of a saved mail it does not always show.
export const shownLacking = async (files: Pick<Files, 'readText'>, known: DriveState | undefined): Promise<ReadonlySet<string>> => {
  const shown = new Set<string>();
  for (const id of known?.lacking ?? []) if (isToMend(pathOf(known, id), (await noteIn(files, known, id)) ?? '')) shown.add(id);
  return shown;
};

// How many documents have now what they lacked: a whole note in place of one that showed the lack, or more files than
// before. One whose new note still lacks a part was not repaired, so it is not told as one. It is not asked for
// again: the converter would give the same.
export const countRepaired = async (files: Pick<Files, 'readText'>, shown: ReadonlySet<string>, before: DriveState | undefined, after: DriveState | undefined): Promise<number> => {
  const left = new Set(after?.lacking);
  const done = (before?.lacking ?? []).filter((id) => !left.has(id) && (shown.has(id) || outputsOf(after, id).length > outputsOf(before, id).length));
  let repaired = 0;
  for (const id of done) {
    const note = await noteIn(files, after, id);
    if (note !== undefined && !isToMend(pathOf(after, id), note)) repaired += 1;
  }
  return repaired;
};

export type AskAgain = {
  readonly driveId: string;
  readonly concurrency: number;
  readonly maxBytes: number;
  readonly known: DriveState;
  readonly lacking: ReadonlyArray<string>;
  // What this run decides on already.
  readonly items: ReadonlyArray<DriveItem>;
};

// `again` are the documents to convert once more, `lacking` those that stay to be done, and `refused` those that Microsoft
// refused to describe, which get the tries of any other.
export type AskedAgain = { readonly again: ReadonlyArray<DriveItem>; readonly refused: ReadonlyArray<Unread>; readonly lacking: ReadonlyArray<string> };

type Answer = { readonly itemId: string; readonly outcome: Result<DriveItem, DriveReaderError> };

type AskAgainDeps = { readonly reader: Pick<DriveReader, 'item'>; readonly logger: Logger };

// Each document read by id, a few at a time. When Microsoft is busy the others wait for the next run, with no try
// counted. A sign-in that ended ends the library.
const answersFor = async (deps: AskAgainDeps, ask: AskAgain, ids: ReadonlyArray<string>): Promise<Result<ReadonlyArray<Answer>, DriveReaderError>> => {
  const answers: Answer[] = [];
  for (let at = 0; at < ids.length; at += ask.concurrency) {
    const read = await Promise.all(ids.slice(at, at + ask.concurrency).map(async (itemId) => ({ itemId, outcome: await deps.reader.item({ driveId: ask.driveId, itemId }) })));
    const errors = read.flatMap(({ outcome }) => (outcome.ok ? [] : [outcome.error]));
    const signedOut = errors.find((error) => error.kind === 'auth');
    if (signedOut !== undefined) return { ok: false, error: signedOut };
    answers.push(...read);
    if (errors.some((error) => isBusyKind(error.kind))) break;
  }
  return ok(answers);
};

// The documents that lack a part, as the source holds them now. One that the sweep named, or that a move or an
// earlier refusal has read already, is not read twice, and one that waits for another try is left to that try. One that is gone keeps the note it has, and so does one that
// is over the size limit now.
export const askAgain = async (deps: AskAgainDeps, ask: AskAgain): Promise<Result<AskedAgain, DriveReaderError>> => {
  const listed = new Set(ask.items.map((item) => item.id));
  const unread = ask.lacking.filter((id) => !listed.has(id) && ask.known.unplaced?.[id] === undefined && ask.known.retry[id] === undefined);
  const answers = await answersFor(deps, ask, unread);
  if (!answers.ok) return answers;
  const gone = new Set(answers.value.flatMap(({ itemId, outcome }) => (!outcome.ok && notFound(outcome.error) ? [itemId] : [])));
  const refused = answers.value.flatMap(({ itemId, outcome }) => {
    if (outcome.ok || gone.has(itemId)) return [];
    deps.logger.warn('sync.reread-failed', { driveId: ask.driveId, itemId, cause: outcome.error.kind });
    return [{ id: itemId, name: ask.known.items[itemId]?.path ?? itemId, reason: `${outcome.error.kind}: ${outcome.error.message}` }];
  });
  const wanted = new Set(ask.lacking);
  const found = [...ask.items.filter((item) => wanted.has(item.id) && item.kind === 'file'), ...answers.value.flatMap(({ outcome }) => (outcome.ok ? [outcome.value] : []))];
  const large = new Set(found.filter((item) => item.size > ask.maxBytes).map((item) => item.id));
  return ok({ again: found.filter((item) => !large.has(item.id)), refused, lacking: ask.lacking.filter((id) => !gone.has(id) && !large.has(id)) });
};
