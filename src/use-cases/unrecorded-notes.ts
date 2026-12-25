import type { Files } from './ports/files.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { STATE_FILE_NAME } from './state-file.ts';

// Tells a note that is on the disk and that no record names: a run that was stopped, or whose record the disk refused,
// made it for the first time, and somebody can have written into it since. What this run writes or moves there itself is no
// such note.
export type UnrecordedNotes = {
  readonly isUnrecorded: (path: string) => Promise<boolean>;
  readonly made: (path: string) => void;
};

// The pages that the tool draws from all the others: nothing of them is lost when they are drawn again.
const DRAWN = /\/(?:_index|_members|_board|_org-chart|_sync-report|Agenda)\.md$/;

const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));

// A disk can give a name back with other capitals or in another Unicode form.
const asCompared = (path: string): string => path.normalize('NFC').toLowerCase();

const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const NAMED_NOTE = /"(?:[^"\\]|\\.)*\.md"/gi;

// Every note that a record names, by its file name. The record is searched as a text, so a damaged one tells what it still holds.
const notesIn = (record: string): ReadonlyMap<string, ReadonlyArray<string>> => {
  const notes = new Map<string, string[]>();
  for (const [quoted] of record.matchAll(NAMED_NOTE)) {
    const said = parseJson(quoted);
    if (!said.ok || typeof said.value !== 'string') continue;
    const note = asCompared(said.value);
    const same = notes.get(baseOf(note));
    if (same === undefined) notes.set(baseOf(note), [note]);
    else same.push(note);
  }
  return notes;
};

export const createUnrecordedNotes = (files: Pick<Files, 'readText'>, kbRoot: string): UnrecordedNotes => {
  const own = new Set<string>();
  // A record can have many megabytes, so it is read one time for a source. What this run adds to it is in `own`.
  let last: { readonly folder: string; readonly notes: ReturnType<typeof notesIn> } | undefined;
  // Nothing when no record is there, or when the disk does not give it now: then a note counts as one that no record names.
  const recordIn = async (folder: string): Promise<ReturnType<typeof notesIn> | undefined> => {
    const state = await files.readText(`${folder}/${STATE_FILE_NAME}`);
    if (!state.ok) return undefined;
    last = { folder, notes: notesIn(state.value) };
    return last.notes;
  };
  // A record names a note by its path in the source, or by its whole path, also one from before the source or the
  // knowledge base had another folder.
  const isNamedIn = (notes: ReturnType<typeof notesIn>, rest: string): boolean => {
    const note = asCompared(rest);
    return (notes.get(baseOf(note)) ?? []).some((one) => one === note || one.endsWith(`/${note}`));
  };
  return {
    isUnrecorded: async (path) => {
      if (own.has(path) || DRAWN.test(path) || !path.endsWith('.md') || folderOf(path) === kbRoot) return false;
      if (last !== undefined && path.startsWith(`${last.folder}/`)) return !isNamedIn(last.notes, path.slice(last.folder.length + 1));
      for (let folder = folderOf(path); folder.length > kbRoot.length; folder = folderOf(folder)) {
        const notes = await recordIn(folder);
        if (notes !== undefined) return !isNamedIn(notes, path.slice(folder.length + 1));
      }
      return true;
    },
    made: (path) => {
      own.add(path);
    },
  };
};
