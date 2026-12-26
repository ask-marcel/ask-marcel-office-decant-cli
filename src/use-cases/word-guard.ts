import { isDrawnPage } from '../domain/drawn-pages.ts';
import { noteTextHash } from '../domain/note-texts.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import type { NoteTexts } from './note-texts.ts';
import type { OldCopies } from './old-copies.ts';
import type { FilesError } from './ports/files.ts';

// What each write does for the words of a person: a note whose text is not the last one of this tool is copied under the
// archive before another text takes its place.
export type WordGuard = {
  // A run read this note, so its next text can hold parts of it.
  readonly saw: (path: string, text: string) => Promise<void>;
  readonly carry: (to: string, from: ReadonlyArray<string>) => void;
  // Whether a write of this file goes through the gate.
  readonly guards: (path: string) => boolean;
  // Says before a write that its text has words of a person in it, taken from the old note. No record names it then.
  readonly holdsWords: (path: string) => void;
  // Lets another text take the place of `held`, the note as it is on the disk now, in two cases and no other: it is the last
  // text of this tool, or an equal copy is under the archive and stays there.
  // Without one, it makes that copy. An error when none could be made: the note must stay.
  readonly keep: (path: string, held: string) => Promise<Result<void, FilesError>>;
  // This text is in the note now, as the tool made it, or the write came to nothing.
  readonly wrote: (path: string, text: string | undefined) => Promise<void>;
  readonly moved: (from: string, to: string) => Promise<void>;
  readonly kept: () => KeptCopies;
  // What came of the write of a note. The syncs name each item that they could not write, but a page that the tool draws
  // from the others only here.
  readonly ended: (path: string, written: Result<void, FilesError>) => void;
  readonly refusedPages: () => ReadonlyArray<RefusedPage>;
  // Starts a source with nothing left of the one before.
  readonly restart: () => void;
};

// `path` starts in the folder of the knowledge base.
export type RefusedPage = { readonly path: string; readonly reason: string };

// The copies since the last start. `changed`: the note was not as the record of its text says. `unknown`: no record says it.
export type KeptCopies = {
  readonly changed: ReadonlyArray<string>;
  readonly unknown: ReadonlyArray<string>;
};

export type WordGuardDeps = {
  readonly texts: NoteTexts;
  readonly copyOf: OldCopies;
  readonly kbRoot: string;
};

// The report of a source holds all that it held before, and each run only adds to it. A task or a page can have that title
// too, in another place.
const REPORT = '_sync-report.md';

const isGuarded = (kbRoot: string, path: string): boolean => {
  if (!path.endsWith('.md') || !path.startsWith(`${kbRoot}/`)) return false;
  const inKb = path.slice(kbRoot.length + 1);
  return !inKb.startsWith('_archive/') && !(inKb.endsWith(`/${REPORT}`) && isDrawnPage(inKb));
};

export const createWordGuard = ({ texts, copyOf, kbRoot }: WordGuardDeps): WordGuard => {
  // The notes that this run read and that can hold the words of a person. A text made of one can hold them too, so it is
  // never recorded as one of the tool alone.
  const doubted = new Set<string>();
  // Of these, the ones whose next text holds words of another note.
  const mixed = new Set<string>();
  // The notes whose next text has lines of a person below it.
  const added = new Set<string>();
  // Such a text, since this run wrote it: the old note with these lines is in a copy. It is not saved, so after a run that was
  // killed the next one copies the note again.
  const ofRun = new Map<string, string>();
  const changed: string[] = [];
  const unknown: string[] = [];
  const refused = new Map<string, string>();
  const carry = (to: string, from: ReadonlyArray<string>): void => {
    if (!from.some((path) => doubted.has(path))) return;
    doubted.add(to);
    mixed.add(to);
  };
  return {
    carry,
    guards: (path) => isGuarded(kbRoot, path),
    holdsWords: (path) => {
      added.add(path);
    },
    saw: async (path, text) => {
      if (!isGuarded(kbRoot, path)) return;
      if ((await texts.whose(path, text)) !== 'own') doubted.add(path);
      else if (!mixed.has(path)) doubted.delete(path);
    },
    keep: async (path, held) => {
      if (!isGuarded(kbRoot, path)) return ok(undefined);
      const last = ofRun.get(path);
      const whose = await texts.whose(path, held);
      if (whose === 'own' || last === noteTextHash(held)) return ok(undefined);
      const made = await copyOf(path, held);
      if (!made.ok) return made;
      (whose === 'changed' || last !== undefined ? changed : unknown).push(made.value.copy);
      return ok(undefined);
    },
    wrote: async (path, text) => {
      const hasAdded = added.delete(path);
      if (text === undefined || !isGuarded(kbRoot, path)) return;
      const isDoubted = doubted.has(path);
      mixed.delete(path);
      ofRun.delete(path);
      if (isDoubted) return;
      if (hasAdded) ofRun.set(path, noteTextHash(text));
      else await texts.wrote(path, text);
    },
    moved: async (from, to) => {
      carry(to, [from]);
      await texts.moved(from, to);
    },
    kept: () => ({ changed: [...changed], unknown: [...unknown] }),
    ended: (path, written) => {
      const page = path.slice(kbRoot.length + 1);
      if (written.ok) refused.delete(page);
      else if ((isDrawnPage(page) && isGuarded(kbRoot, path)) || page === REPORT) refused.set(page, written.error.message);
    },
    refusedPages: () => [...refused].map(([path, reason]) => ({ path, reason: `this page stays as it was, and the next run draws it again: ${reason}` })),
    restart: () => {
      refused.clear();
      changed.length = 0;
      unknown.length = 0;
    },
  };
};
