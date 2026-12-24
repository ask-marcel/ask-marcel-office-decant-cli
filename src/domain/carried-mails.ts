import { extensionOf } from './conversion-plan.ts';
import { withEnd, withoutFrontMatter } from './front-matter.ts';
import { unwrapSafelinks } from './safelink.ts';
import { textOfStored } from './thread-card.ts';

// A mail that a saved mail carried: the file as it came, and the note made of it beside it.
export type CarriedMail = { readonly file: string; readonly note: string };

// An archive and the notes of the files it held. `card` is the note of the archive itself, beside the folder, which one
// that a message carried or linked to has, and one of a library does not.
export type UnpackedArchive = { readonly archive: string; readonly notes: ReadonlyArray<string>; readonly card?: string };

const MAILS: ReadonlySet<string | undefined> = new Set(['eml', 'msg']);

const TABLES: ReadonlySet<string | undefined> = new Set(['csv']);

const splitPath = (path: string): { readonly folder: string; readonly name: string } => {
  const at = path.lastIndexOf('/');
  return { folder: path.slice(0, at), name: path.slice(at + 1) };
};

const nameOf = (path: string): string => splitPath(path).name;

const isNote = (path: string): boolean => path.endsWith('.md');

const besideTheirNote = (files: ReadonlyArray<string>, kinds: ReadonlySet<string | undefined>): ReadonlyArray<CarriedMail> => {
  const held = new Set(files);
  return [...held].filter((file) => kinds.has(extensionOf(nameOf(file))) && held.has(`${file}.md`)).map((file) => ({ file, note: `${file}.md` }));
};

export const carriedMailsIn = (files: ReadonlyArray<string>): ReadonlyArray<CarriedMail> => besideTheirNote(files, MAILS);

export const unpackedArchivesIn = (files: ReadonlyArray<string>): ReadonlyArray<UnpackedArchive> => {
  const held = new Set(files);
  const notes = [...held].filter(isNote);
  return [...held]
    .filter((file) => extensionOf(nameOf(file)) === 'zip')
    .map((archive) => {
      const { folder, name } = splitPath(archive);
      const card = `${splitPath(folder).folder}/${name}.md`;
      return { archive, notes: notes.filter((note) => note.startsWith(`${folder}/`)), ...(held.has(card) ? { card } : {}) };
    });
};

// Each note about a file that is beside it on the disk: of a table, of a file of an archive, and of the archive.
export const notesByTheirFile = (files: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...besideTheirNote(files, TABLES).map(({ note }) => note),
  ...unpackedArchivesIn(files).flatMap(({ notes, card }) => (card === undefined ? notes : [...notes, card])),
];

// The list of the files of an archive, as `renderZipManifest` opens it: its name, and how many there are.
const LIST = /^\n\n(?:No|\d+) files\./;

// The card of an archive with what was read out of it exchanged, and every other line as it was. For a message that
// carried the archive that is its list, and for one that linked to it the text of one file. The words of Outlook around
// a link are off in a card. A card with neither is not one to change: none.
export const withArchiveText = (card: string, one: UnpackedArchive, list: string, texts: ReadonlyArray<{ readonly old: string; readonly next: string }>): string | undefined => {
  const held = textOfStored(card);
  const heading = `# ${nameOf(one.archive)}`;
  if (held.startsWith(heading) && LIST.test(held.slice(heading.length))) return withEnd(card, held, unwrapSafelinks(list));
  for (const { old, next } of texts) {
    const changed = withEnd(card, unwrapSafelinks(withoutFrontMatter(old)), unwrapSafelinks(withoutFrontMatter(next)));
    if (changed !== undefined) return changed;
  }
  return undefined;
};
