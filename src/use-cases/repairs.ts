import type { Result } from '../domain/result.ts';
import { changedFilesLine, changedLine, putAsideLine, unknownFilesLine, unknownLine } from '../domain/mended-notes.ts';
import type { SafeText } from '../domain/repair-mark.ts';
import { CALENDAR_NAME } from '../domain/calendar-state.ts';
import { textHash } from '../domain/content-hash.ts';
import { CATEGORY_FOLDER } from '../domain/kb-category.ts';
import type { RunFiles } from './record-rows.ts';
import type { SourceRun } from './sync-site.ts';
import type { WordGuard } from './word-guard.ts';

// `isKept` says that a copy of it is under the archive.
export type Before = { readonly note: string; readonly isKept: boolean };

// The notes that a one-time repair writes again, although nothing changed at the source. Each place that starts such a
// repair names them, also on a later try, and only these are looked through for the words of a person before they are
// written over. `copied` tells of each old note that was copied under the archive for that.
export type Repairs = {
  readonly name: (paths: ReadonlyArray<string>, reasons?: ReadonlyArray<string>, safe?: ReadonlyArray<SafeText>) => void;
  // The notes of a source whose record is lost: all of it is read again, and nobody knows which note holds the words of a
  // person. It holds for the whole run. `isPart`: the folder is the one of a library or a channel.
  readonly rereads: (folder: string, isPart?: boolean) => void;
  readonly isNamed: (path: string) => boolean;
  // The note has this text on the disk now, and no word of a person is in this text alone.
  readonly makeSafe: (path: string, text: string) => void;
  // A text that was made from the note itself can hold the words of a person in any part of it.
  readonly doubt: (path: string) => void;
  // Whether that was said of exactly this text, by this run or by one before.
  readonly isSafe: (path: string, text: string) => boolean;
  readonly safeText: (path: string) => string | undefined;
  // Why version 0.3.0 left files out, in the words of its notes.
  readonly reasons: () => ReadonlyArray<string>;
  // The people that a note of a plan showed by an id, and whose names are known now.
  readonly called: (names: ReadonlyMap<string, string>) => void;
  readonly names: () => ReadonlyMap<string, string>;
  // The old note, when a write of this source did not settle it: another write of the same note can follow.
  readonly before: (path: string) => Before | undefined;
  readonly remember: (path: string, before: Before) => void;
  readonly copied: (copy: string) => void;
  // The copies since the last start. A source that is stopped never ends, so they are read while it still works.
  readonly copies: () => ReadonlyArray<string>;
  // The first day folder of the archive that the prune at the end of this run leaves, and what tells of a file there that a
  // later run deletes, since an earlier prune could not. Both are known before the first source starts.
  readonly keepArchiveFrom: (day: string, canDelete?: (path: string) => Promise<boolean>) => void;
  readonly staysInArchive: (folder: string, copy: string) => Promise<boolean>;
  // Starts a source with nothing left of the one before.
  readonly restart: () => void;
};

const NOTE = '.md';

// A page that the tool draws from all the others: nothing of it is lost when it is drawn again. It is in the folder of
// the source, or in the one of a library, a channel or a chat. Any other file with such a name came from the source: a task,
// a page of a notebook or a card can have such a title too, one folder below its source.
const DRAWN: ReadonlySet<string> = new Set(['_index.md', '_members.md', '_board.md', '_org-chart.md', '_sync-report.md']);
const TITLED = [CATEGORY_FOLDER.todo, CATEGORY_FOLDER.notebook, CATEGORY_FOLDER.plan];
const isTitled = (folder: string): boolean => TITLED.includes(folder.split('/').at(-2) ?? '') || folder.split('/').at(-1) === CALENDAR_NAME;
const isDrawn = (place: ReadonlyArray<string>, isPart: boolean): boolean => DRAWN.has(place.at(-1) ?? '') && place.length <= (isPart ? 1 : 2);

export const createRepairs = (): Repairs => {
  const named = new Set<string>();
  const texts = new Map<string, string>();
  const folders: { readonly start: string; readonly isPart: boolean }[] = [];
  const isReread = (path: string): boolean =>
    path.endsWith(NOTE) && folders.some(({ start, isPart }) => path.startsWith(start) && !isDrawn(path.slice(start.length).split('/'), isPart));
  const held = new Map<string, Before>();
  const reasons = new Set<string>();
  const people = new Map<string, string>();
  const copies: string[] = [];
  let firstKept = '';
  let isDeleted: ((path: string) => Promise<boolean>) | undefined;
  return {
    name: (paths, said = [], safe = []) => {
      for (const { note, text } of safe) texts.set(note, text);
      for (const reason of said) reasons.add(reason);
      for (const path of paths) if (path.endsWith(NOTE)) named.add(path);
    },
    makeSafe: (path, text) => {
      texts.set(path, textHash(text));
    },
    doubt: (path) => {
      texts.delete(path);
    },
    isSafe: (path, text) => texts.get(path) === textHash(text),
    safeText: (path) => texts.get(path),
    rereads: (folder, isPart = false) => {
      folders.push({ start: `${folder}/`, isPart: isPart || isTitled(folder) });
    },
    isNamed: (path) => named.has(path) || isReread(path),
    reasons: () => [...reasons],
    called: (names) => {
      for (const [id, name] of names) people.set(id, name);
    },
    names: () => people,
    before: (path) => held.get(path),
    remember: (path, before) => {
      held.set(path, before);
    },
    copied: (copy) => {
      copies.push(copy);
    },
    copies: () => copies,
    keepArchiveFrom: (day, canDelete) => {
      firstKept = day;
      isDeleted = canDelete;
    },
    staysInArchive: async (folder, copy) => folder >= firstKept && (await isDeleted?.(copy)) !== true,
    restart: () => {
      named.clear();
      texts.clear();
      held.clear();
      reasons.clear();
      copies.length = 0;
    },
  };
};

// What was copied before a write, in one sentence for each cause. `told`: the copies that a repair tells of itself.
export const wordsLine = (kbRoot: string, words: Pick<WordGuard, 'kept'> | undefined, told: ReadonlyArray<string> = []): string | undefined => {
  const { changed, unknown } = words?.kept() ?? { changed: [], unknown: [] };
  const isNote = (copy: string): boolean => copy.endsWith('.md');
  const notesOf = (copies: ReadonlyArray<string>): ReadonlyArray<string> => copies.filter((copy) => isNote(copy) && !told.includes(copy));
  const filesOf = (copies: ReadonlyArray<string>): ReadonlyArray<string> => copies.filter((copy) => !isNote(copy));
  const lines = [
    changedLine(kbRoot, notesOf(changed)),
    unknownLine(kbRoot, notesOf(unknown)),
    changedFilesLine(kbRoot, filesOf(changed)),
    unknownFilesLine(kbRoot, filesOf(unknown)),
  ].filter((line) => line !== undefined);
  return lines.length === 0 ? undefined : lines.join(' ');
};

// The pages that could not be drawn again, as failures of their source. One that the sync named itself is not told again.
const withRefusedPages = (run: SourceRun, words: Pick<WordGuard, 'refusedPages'> | undefined): SourceRun => {
  const named = run.notes.failed.map(({ path }) => path);
  const pages = (words?.refusedPages() ?? []).filter(({ path }) => !named.some((one) => path === one || path.endsWith(`/${one}`)));
  if (pages.length === 0) return run;
  return { ...run, summary: { ...run.summary, failed: run.summary.failed + pages.length }, notes: { ...run.notes, failed: [...run.notes.failed, ...pages] } };
};

export type SyncRepairedDeps<I, E> = {
  readonly words?: Pick<WordGuard, 'kept' | 'refusedPages' | 'restart'>;
  readonly repairs: Repairs;
  readonly kbRoot: string;
  readonly sync: (input: I) => Promise<Result<SourceRun, E>>;
};

// A sync that says in its report, and on the screen, how many old notes were copied for the words of a person, and where.
// One that stops says it too.
export const createSyncRepaired =
  <I extends Pick<RunFiles, 'beforeStop'>, E>({ repairs, words, kbRoot, sync }: SyncRepairedDeps<I, E>) =>
  async (input: I): Promise<Result<SourceRun, E>> => {
    repairs.restart();
    words?.restart();
    const said = (): string | undefined => {
      const lines = [putAsideLine(kbRoot, repairs.copies()), wordsLine(kbRoot, words, repairs.copies())].filter((line) => line !== undefined);
      return lines.length === 0 ? undefined : lines.join(' ');
    };
    input.beforeStop?.({ putAside: said });
    const run = await sync(input);
    const done = run.ok ? { ...run, value: withRefusedPages(run.value, words) } : run;
    const line = said();
    words?.restart();
    if (!done.ok || line === undefined) return done;
    const { notes, remark } = done.value;
    return { ok: true, value: { ...done.value, notes: { ...notes, putAside: line }, remark: remark === undefined ? line : `${remark}\n${line}` } };
  };
