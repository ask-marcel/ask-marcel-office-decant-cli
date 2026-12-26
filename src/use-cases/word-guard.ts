import { isDrawnPage } from '../domain/drawn-pages.ts';
import { noteTextHash } from '../domain/note-texts.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import type { NoteTexts } from './note-texts.ts';
import type { OldCopies } from './old-copies.ts';
import type { FilesError } from './ports/files.ts';

// What an ordinary write does for the words of a person: a note whose text is not the last one of this tool is copied under
// the archive before another text takes its place.
export type WordGuard = {
  // A run read this note, so its next text can hold parts of it.
  readonly saw: (path: string, text: string) => Promise<void>;
  readonly carry: (to: string, from: ReadonlyArray<string>) => void;
  // Nothing when no copy is needed or when it is there. An error when none could be made: the note must stay.
  readonly keep: (path: string, held: string) => Promise<Result<void, FilesError>>;
  // A repair made the copy of this note by itself, and `text` is what it left there, with lines of a person or without.
  readonly repaired: (path: string, text: string) => void;
  // This text is in the note now, as the tool made it.
  readonly wrote: (path: string, text: string) => Promise<void>;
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
  // The notes that this run copied, and the hash of the text that it wrote there after that: the copy has each word of a person in it.
  const copied = new Set<string>();
  const settled = new Map<string, string>();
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
    saw: async (path, text) => {
      if (!isGuarded(kbRoot, path)) return;
      if ((await texts.whose(path, text)) !== 'own') doubted.add(path);
      else if (!mixed.has(path)) doubted.delete(path);
    },
    keep: async (path, held) => {
      if (!isGuarded(kbRoot, path) || settled.get(path) === noteTextHash(held)) return ok(undefined);
      const whose = await texts.whose(path, held);
      if (whose === 'own') return ok(undefined);
      const made = await copyOf(path, held);
      if (!made.ok) return made;
      copied.add(path);
      (whose === 'changed' ? changed : unknown).push(made.value.copy);
      return ok(undefined);
    },
    repaired: (path, text) => {
      copied.add(path);
      if (isGuarded(kbRoot, path) && !mixed.has(path)) settled.set(path, noteTextHash(text));
    },
    wrote: async (path, text) => {
      if (!isGuarded(kbRoot, path)) return;
      settled.delete(path);
      if (!doubted.has(path)) await texts.wrote(path, text);
      else if (copied.has(path) && !mixed.has(path)) settled.set(path, noteTextHash(text));
      mixed.delete(path);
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
