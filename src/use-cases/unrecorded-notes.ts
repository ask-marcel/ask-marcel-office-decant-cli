import { isDrawnPage } from '../domain/drawn-pages.ts';
import { CATEGORY_FOLDER } from '../domain/kb-category.ts';
import { MAILBOX_NAME } from '../domain/mail-state.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { Files } from './ports/files.ts';
import { STATE_FILE_NAME } from './state-file.ts';

// Tells a note that is on the disk and that no record names: a run that was stopped, or whose record the disk refused,
// made it for the first time, and somebody can have written into it since. What this run writes or moves there itself is no
// such note.
export type UnrecordedNotes = {
  readonly isUnrecorded: (path: string) => Promise<boolean>;
  readonly made: (path: string) => void;
};

const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));

// A disk can give a name back with other capitals or in another Unicode form.
const asCompared = (path: string): string => path.normalize('NFC').toLowerCase();

const NAMED_NOTE = /"(?:[^"\\]|\\.)*\.md"/g;

// These two name their notes from their own folder. All others do it from the folder of the knowledge base.
const NAMES_FROM_ITSELF: ReadonlySet<string> = new Set([MAILBOX_NAME, CATEGORY_FOLDER.group]);

// `files` gives each record with its paths in the folder of this run, as a sync reads it.
export const createUnrecordedNotes = (files: Pick<Files, 'readText'>, kbRoot: string): UnrecordedNotes => {
  const own = new Set<string>();
  const inKb = (path: string): string => path.slice(kbRoot.length + 1);
  // Every note that a record names, by its place in the source. The folder of the source itself can have had another name
  // before, so its segments are counted and not compared: a note with the same end in a deeper folder is another one.
  const notesIn = (record: string, folder: string): ReadonlySet<string> => {
    const source = inKb(folder).split('/');
    const notes = new Set<string>();
    for (const [quoted] of record.matchAll(NAMED_NOTE)) {
      const said = parseJson(quoted);
      if (!said.ok || typeof said.value !== 'string') continue;
      const segments = inKb(said.value).split('/');
      if (said.value.startsWith(`${kbRoot}/`) && segments[0] === source[0]) notes.add(asCompared(segments.slice(source.length).join('/')));
      else if (NAMES_FROM_ITSELF.has(source[0] ?? '')) notes.add(asCompared(said.value));
    }
    return notes;
  };
  // A record can have many megabytes, so it is read one time for a source. What this run adds to it is in `own`.
  let last: { readonly folder: string; readonly notes: ReadonlySet<string> } | undefined;
  // Nothing when no record is there, or when the disk does not give it now: then a note counts as one that no record names.
  const recordOver = async (path: string): Promise<typeof last> => {
    if (last !== undefined && path.startsWith(`${last.folder}/`)) return last;
    for (let folder = folderOf(path); folder.length > kbRoot.length; folder = folderOf(folder)) {
      const state = await files.readText(`${folder}/${STATE_FILE_NAME}`);
      if (!state.ok) continue;
      last = { folder, notes: notesIn(state.value, folder) };
      return last;
    }
    return undefined;
  };
  return {
    isUnrecorded: async (path) => {
      if (own.has(path) || !path.endsWith('.md') || folderOf(path) === kbRoot || isDrawnPage(inKb(path))) return false;
      const record = await recordOver(path);
      return record?.notes.has(asCompared(path.slice(record.folder.length + 1))) !== true;
    },
    made: (path) => {
      own.add(path);
    },
  };
};
