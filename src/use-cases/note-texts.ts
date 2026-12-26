import { NOTE_TEXTS_FILE, contentCode, parseNoteTexts, placeOfNote, serializeNoteTexts } from '../domain/note-texts.ts';
import type { Content } from '../domain/note-texts.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';

// A run that writes thousands of notes saves its records so often and no more. One that is killed loses the last of them,
// which costs a spare copy of each of these notes when it changes.
const REST_MS = 10_000;

// Whether what a note or another file holds is the last that this tool wrote there, something else, or of which no record tells.
export type Whose = 'own' | 'changed' | 'unknown';

export type NoteTexts = {
  readonly whose: (path: string, held: Content) => Promise<Whose>;
  // Only for a text of this tool that holds no word of a person: such a note is written over with no copy.
  readonly wrote: (path: string, written: Content) => Promise<void>;
  // The text goes with the note. One that goes to the archive can come back when the write after it is refused.
  readonly moved: (from: string, to: string) => Promise<void>;
  readonly removed: (path: string) => Promise<void>;
  // Saves what is new, at the end of a source or of a run.
  readonly save: () => Promise<void>;
};

export type NoteTextsDeps = {
  readonly files: Pick<Files, 'readText' | 'writeText'>;
  readonly kbRoot: string;
  readonly logger: Pick<Logger, 'warn'>;
  readonly now: () => number;
};

type Held = {
  readonly path: string;
  readonly texts: Map<string, string>;
  // Notes that are not there any more. They leave the record at the end of the source.
  readonly gone: Set<string>;
  // The disk did not give the record. It is not written over in this run: the next one can read it again.
  readonly isRefused: boolean;
  isNew: boolean;
  savedAt: number;
};

const ARCHIVE = '_archive';

export const createNoteTexts = ({ files, kbRoot, logger, now }: NoteTextsDeps): NoteTexts => {
  const records = new Map<string, Promise<Held>>();
  const read = async (folder: string): Promise<Held> => {
    const path = [kbRoot, ...(folder === '' ? [] : [folder]), NOTE_TEXTS_FILE].join('/');
    const text = await files.readText(path);
    const isRefused = !text.ok && text.error.kind !== 'not-found';
    if (isRefused) logger.warn('note-texts.unread', { path });
    return {
      path,
      texts: new Map(text.ok ? parseNoteTexts(text.value) : []),
      gone: new Set(),
      isRefused,
      isNew: false,
      savedAt: now(),
    };
  };
  const at = async (path: string): Promise<{ readonly record: Held; readonly note: string }> => {
    const { folder, note } = placeOfNote(path.slice(kbRoot.length + 1));
    const record = records.get(folder) ?? read(folder);
    records.set(folder, record);
    return { record: await record, note };
  };
  // The folder of a renamed source is empty, and a record of nothing must not make it anew.
  const isNeedless = async ({ path, texts }: Held): Promise<boolean> => {
    if (texts.size > 0) return false;
    const there = await files.readText(path);
    return !there.ok && there.error.kind === 'not-found';
  };
  const saveOne = async (record: Held): Promise<void> => {
    if (!record.isNew || record.isRefused || (await isNeedless(record))) return;
    record.isNew = false;
    record.savedAt = now();
    const written = await files.writeText(record.path, serializeNoteTexts(record.texts));
    if (written.ok) return;
    record.isNew = true;
    logger.warn('note-texts.unsaved', {
      path: record.path,
      cause: written.error.kind,
    });
  };
  const put = async (path: string, written: string): Promise<void> => {
    const { record, note } = await at(path);
    record.gone.delete(note);
    if (record.texts.get(note) !== written) {
      record.texts.set(note, written);
      record.isNew = true;
    }
    if (now() - record.savedAt >= REST_MS) await saveOne(record);
  };
  const isKept = (path: string): boolean => path.startsWith(`${kbRoot}/`) && !path.startsWith(`${kbRoot}/${ARCHIVE}/`);
  const removed = async (path: string): Promise<void> => {
    if (!isKept(path)) return;
    const { record, note } = await at(path);
    if (record.texts.has(note)) record.gone.add(note);
  };
  return {
    whose: async (path, held) => {
      const { record, note } = await at(path);
      const last = record.texts.get(note);
      if (last === undefined) return 'unknown';
      return last === contentCode(held) ? 'own' : 'changed';
    },
    wrote: async (path, written) => put(path, contentCode(written)),
    moved: async (from, to) => {
      const before = isKept(from) ? await at(from) : undefined;
      const own = before?.record.texts.get(before.note);
      await removed(from);
      if (!isKept(to)) return;
      if (own !== undefined) return put(to, own);
      const after = await at(to);
      after.record.gone.delete(after.note);
    },
    removed,
    save: async () => {
      for (const one of records.values()) {
        const record = await one;
        for (const note of record.gone) if (record.texts.delete(note)) record.isNew = true;
        record.gone.clear();
        await saveOne(record);
      }
    },
  };
};
