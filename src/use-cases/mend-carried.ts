import { linkMembers } from '../domain/archive-members.ts';
import { carriedMailsIn, carriedPagesIn, carriedZipsIn, notesByTheirFile, unpackedArchivesIn, withArchiveText } from '../domain/carried-mails.ts';
import type { CarriedMail, UnpackedArchive } from '../domain/carried-mails.ts';
import { cardsOf } from '../domain/cut-files.ts';
import { isStampedWith, withBody, withoutFrontMatter } from '../domain/front-matter.ts';
import { relativeTo } from '../domain/index-page.ts';
import { UNOPENED_ZIP_NOTE } from '../domain/kb-document.ts';
import { besideTheNote, inPlainWords, oldLosses } from '../domain/library-hints.ts';
import type { ReportEntry } from '../domain/report.ts';
import { unwrapSafelinks } from '../domain/safelink.ts';
import { hasWrongLetters } from '../domain/wrong-letters.ts';
import { renderZipManifest } from '../domain/zip-manifest.ts';
import { ok } from '../domain/result.ts';
import { peekAt } from './peek-at.ts';
import { carriedZipText } from './carried-text.ts';
import type { ArchiveEntries, DriveReader } from './ports/drive-reader.ts';
import type { Files, FilesError } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { Repairs } from './repairs.ts';

export type MendCarriedDeps = {
  readonly files: Pick<Files, 'readText' | 'writeText'>;
  readonly logger: Logger;
  readonly reader: Pick<DriveReader, 'localMarkdown' | 'localArchive'>;
  readonly repairs?: Pick<Repairs, 'name' | 'doubt'>;
};

// A note that the disk did not give or did not take: the next run tries it again.
export type RefusedNote = { readonly note: string; readonly reason: string };

export const unmended = (kbRoot: string, refused: ReadonlyArray<RefusedNote>): ReadonlyArray<ReportEntry> =>
  refused.map(({ note, reason }) => ({ path: relativeTo(kbRoot, note), reason: `its note could not be repaired: ${reason}` }));

export type Mended = { readonly mended: number; readonly refused: ReadonlyArray<RefusedNote> };

const NOTHING: Mended = { mended: 0, refused: [] };

const refusedBy = (note: string, error: FilesError): Mended => ({ mended: 0, refused: [{ note, reason: `${error.kind}: ${error.message}` }] });

const together = (all: ReadonlyArray<Mended>): Mended => ({
  mended: all.reduce((total, one) => total + one.mended, 0),
  refused: all.flatMap((one) => one.refused),
});

const lacksQuoted = (note: string): boolean => oldLosses(note).includes('quoted');

// The note with its new text, when that is no worse than the one it has: a text that came back empty, or as
// short and with the same part cut, is not written.
const better = (old: string, text: string): string | undefined => {
  if (text.trim().length === 0 || (lacksQuoted(text) && text.trim().length <= withoutFrontMatter(old).length)) return undefined;
  return withBody(old, text);
};

const written = async (deps: MendCarriedDeps, note: string, text: string | undefined): Promise<Mended> => {
  if (text === undefined) return NOTHING;
  deps.repairs?.name([note]);
  const wrote = await deps.files.writeText(note, text);
  deps.repairs?.doubt(note);
  return wrote.ok ? { mended: 1, refused: [] } : refusedBy(note, wrote.error);
};

const unread = (deps: MendCarriedDeps, path: string, cause: string): Mended => {
  deps.logger.warn('mend.unread', { path, cause });
  return NOTHING;
};

type Read = { readonly note: string; readonly text: string };

// The notes that are there, and what the disk said of those that it did not give. One that is gone is not made again.
const readNotes = async (deps: MendCarriedDeps, notes: ReadonlyArray<string>): Promise<{ readonly read: ReadonlyArray<Read>; readonly refused: Mended }> => {
  const read: Read[] = [];
  const refused: Mended[] = [];
  for (const note of notes) {
    const text = await deps.files.readText(note);
    if (text.ok) read.push({ note, text: text.value });
    else if (text.error.kind !== 'not-found') refused.push(refusedBy(note, text.error));
  }
  return { read, refused: together(refused) };
};

const mendMail = async (deps: MendCarriedDeps, mail: CarriedMail): Promise<Mended> => {
  const { read, refused } = await readNotes(deps, [mail.note]);
  const old = read[0]?.text ?? '';
  if (!lacksQuoted(old)) return refused;
  const text = await deps.reader.localMarkdown(mail.file);
  return text.ok ? written(deps, mail.note, better(old, text.value)) : unread(deps, mail.file, text.error.kind);
};

type Exchange = { readonly note: string; readonly old: string; readonly next: string };

// What stopped the card of the archive, which holds words of its files too, or nothing.
const mendCard = async (deps: MendCarriedDeps, one: UnpackedArchive, entries: ArchiveEntries, notes: ReadonlyArray<Exchange>): Promise<Mended | undefined> => {
  if (one.card === undefined) return undefined;
  const card = await deps.files.readText(one.card);
  if (!card.ok) return card.error.kind === 'not-found' ? undefined : refusedBy(one.card, card.error);
  const list = renderZipManifest(one.archive.slice(one.archive.lastIndexOf('/') + 1), entries, entries.totalEntries);
  const next = withArchiveText(card.value, one, list, notes);
  deps.repairs?.name([one.card]);
  const wrote = next === undefined ? ok(undefined) : await deps.files.writeText(one.card, next);
  deps.repairs?.doubt(one.card);
  return wrote.ok ? undefined : refusedBy(one.card, wrote.error);
};

// The card is written before the notes, so a run stopped between the two still finds the notes to do.
const withCard = async (deps: MendCarriedDeps, one: UnpackedArchive, entries: ArchiveEntries, notes: ReadonlyArray<Exchange>): Promise<Mended> => {
  if (notes.length === 0) return NOTHING;
  const stopped = await mendCard(deps, one, entries, notes);
  if (stopped !== undefined) return stopped;
  const done: Mended[] = [];
  for (const { note, next } of notes) done.push(await written(deps, note, next));
  return together(done);
};

const mendArchive = async (deps: MendCarriedDeps, one: UnpackedArchive): Promise<Mended> => {
  const { read, refused } = await readNotes(deps, one.notes);
  if (!read.some(({ text }) => lacksQuoted(text))) return refused;
  const entries = await deps.reader.localArchive(one.archive);
  if (!entries.ok) return together([refused, unread(deps, one.archive, entries.error.kind)]);
  // The note of each file, told by the path that its stamp names.
  const held = entries.value.flatMap((entry) => {
    const found = read.find(({ text }) => isStampedWith(text, ['zip_entry', entry.path]));
    return found === undefined ? [] : [{ entry, ...found }];
  });
  const files = new Map(held.map(({ entry, note }) => [entry.path, note]));
  const notes = held.flatMap(({ entry, note, text }) => {
    const next = lacksQuoted(text) ? better(text, linkMembers(unwrapSafelinks(entry.text ?? ''), entry.path, files)) : undefined;
    return next === undefined ? [] : [{ note, old: text, next }];
  });
  return together([refused, await withCard(deps, one, entries.value, notes)]);
};

// Version 0.3.0 wrote an empty note for a zip that a saved mail carried. A note with any word in it stays. One that only
// says now that the zip does not open is not counted, and one of a zip that was not read for another reason stays empty.
const mendZip = async (deps: MendCarriedDeps, zip: CarriedMail): Promise<Mended> => {
  const { read, refused } = await readNotes(deps, [zip.note]);
  const old = read[0]?.text;
  if (old === undefined || withoutFrontMatter(old).trim().length > 0) return refused;
  const text = await carriedZipText(deps.reader, zip.file);
  if (!text.ok) return unread(deps, zip.file, text.error.kind);
  const done = await written(deps, zip.note, withBody(old, besideTheNote(text.value)));
  return text.value === UNOPENED_ZIP_NOTE ? { ...done, mended: 0 } : done;
};

// A table that was too large for its note, and a file of a zip that has no text, were told in words of the converter.
// Nothing is missing on the disk, so only the sentence is exchanged, and it is not counted.
const sayPlainly = async (deps: MendCarriedDeps, files: ReadonlyArray<string>): Promise<Mended> => {
  const { beside, inside } = notesByTheirFile(files);
  const { read, refused } = await readNotes(deps, [...beside, ...inside]);
  const done: Mended[] = [refused];
  for (const { note, text } of read) {
    const plain = beside.includes(note) ? besideTheNote(inPlainWords(text)) : inPlainWords(text);
    if (plain !== text) done.push({ ...(await written(deps, note, plain)), mended: 0 });
  }
  return together(done);
};

// Version 0.3.0 cut the quoted earlier mails out of each mail that a zip or a saved mail carried. The mail itself
// is on the disk, so its note is made again from there, with no call to Microsoft 365. A note that has its whole
// text is left as it is, so a run that was stopped goes on where it was.
export const mendCarried = async (deps: MendCarriedDeps, files: ReadonlyArray<string>): Promise<Mended> => {
  const done: Mended[] = [];
  for (const mail of carriedMailsIn(files)) done.push(await mendMail(deps, mail));
  for (const zip of carriedZipsIn(files)) done.push(await mendZip(deps, zip));
  for (const archive of unpackedArchivesIn(files)) done.push(await mendArchive(deps, archive));
  const { mended, refused } = together([...done, await sayPlainly(deps, files)]);
  return { mended, refused: [...new Map(refused.map((one) => [one.note, one])).values()] };
};

// `isUnread` says that the disk did not give the note, so it was maybe right.
export type WrongPage = CarriedMail & { readonly isUnread?: true };

// The tables and the pages that a saved mail carried and that version 0.3.0 read in the wrong character set. A note that
// the disk does not give now counts as one, since nobody can tell.
export const wrongPages = async (files: Pick<Files, 'readText'>, held: ReadonlyArray<string>): Promise<ReadonlyArray<WrongPage>> => {
  const cards = new Set(cardsOf(held));
  const wrong: WrongPage[] = [];
  for (const page of carriedPagesIn(held).filter(({ note }) => !cards.has(note))) {
    const text = await peekAt(files, page.note);
    if (text.ok && hasWrongLetters(page.file, text.value)) wrong.push(page);
    if (!text.ok && text.error.kind !== 'not-found') wrong.push({ ...page, isUnread: true });
  }
  return wrong;
};

const mendPage = async (deps: MendCarriedDeps, page: WrongPage): Promise<Mended> => {
  const { read, refused } = await readNotes(deps, [page.note]);
  const old = read[0]?.text;
  if (old === undefined) return refused;
  if (!hasWrongLetters(page.file, old)) return { mended: page.isUnread === true ? 0 : 1, refused: [] };
  const text = await deps.reader.localMarkdown(page.file);
  if (!text.ok) return unread(deps, page.file, text.error.kind);
  return hasWrongLetters(page.file, text.value) ? NOTHING : written(deps, page.note, better(old, text.value));
};

// The same after the sync, which reads each of these saved mails again whole. The notes of one that is gone at the source
// are made again from the disk. Both are counted.
export const mendPages = async (deps: MendCarriedDeps, pages: ReadonlyArray<WrongPage>): Promise<Mended> => {
  const done: Mended[] = [];
  for (const page of pages) done.push(await mendPage(deps, page));
  return together(done);
};
