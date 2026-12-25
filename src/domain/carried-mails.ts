import { extensionOf } from './conversion-plan.ts';
import { withEnd, withoutFrontMatter } from './front-matter.ts';
import { unwrapSafelinks } from './safelink.ts';
import { textOfStored } from './thread-card.ts';

// A mail that a saved mail carried: the file as it came, and the note made of it beside it.
export type CarriedMail = { readonly file: string; readonly note: string };

// An archive and the notes of the files it held. `card` is the note of the archive itself, beside the folder, which one
// that a message carried or linked to has, and one of a library does not.
export type UnpackedArchive = { readonly archive: string; readonly notes: ReadonlyArray<string>; readonly card?: string };

const NOT_FOUND = -1;

const MAILS: ReadonlySet<string | undefined> = new Set(['eml', 'msg']);

const ZIPS: ReadonlySet<string | undefined> = new Set(['zip']);

const TABLES: ReadonlySet<string | undefined> = new Set(['csv']);

const PAGES: ReadonlySet<string | undefined> = new Set(['csv', 'htm', 'html']);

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

// A table or a page that a saved mail carried. The card of one that a message carried has the same name, and is no note
// to make again from the disk.
export const carriedPagesIn = (files: ReadonlyArray<string>): ReadonlyArray<CarriedMail> => besideTheirNote(files, PAGES);

// A zip that a saved mail carried, whose note is beside it.
export const carriedZipsIn = (files: ReadonlyArray<string>): ReadonlyArray<CarriedMail> => besideTheirNote(files, ZIPS);

// Each note about a file that is on the disk: a table beside its note, and a file in an archive, with the card of the archive.
export const notesByTheirFile = (files: ReadonlyArray<string>): { readonly beside: ReadonlyArray<string>; readonly inside: ReadonlyArray<string> } => ({
  beside: besideTheirNote(files, TABLES).map(({ note }) => note),
  inside: unpackedArchivesIn(files).flatMap(({ notes, card }) => (card === undefined ? notes : [...notes, card])),
});

type Exchanged = { readonly old: string; readonly next: string };

// The list that `renderZipManifest` wrote at the end of a card, and what somebody added below it: a heading with the name
// of the archive, how many files there are, and one line for each.
const listIn = (held: string, name: string): { readonly added: string } | undefined => {
  const lines = held.split('\n');
  const count = /^(\d+) files\.$/.exec(lines[2] ?? '')?.[1];
  const first = lines.findIndex((line) => line.startsWith('- '));
  if (lines[0] !== `# ${name}` || count === undefined || first === NOT_FOUND) return undefined;
  return { added: lines.slice(first + Number(count)).join('\n') };
};

// The card of an archive with what was read out of it exchanged, and every other line as it was. For a message that
// carried the archive that is its list, and for one that linked to it the text of one file. The words of Outlook around
// a link are off in a card. A card with neither is not one to change: none.
export const withArchiveText = (card: string, one: UnpackedArchive, list: string, texts: ReadonlyArray<Exchanged>): string | undefined => {
  const held = textOfStored(card);
  const found = listIn(held, nameOf(one.archive));
  if (found !== undefined) return withEnd(card, held, `${unwrapSafelinks(list).trimEnd()}\n${found.added}`);
  for (const { old, next } of texts) {
    const changed = withEnd(card, unwrapSafelinks(withoutFrontMatter(old)), unwrapSafelinks(withoutFrontMatter(next)));
    if (changed !== undefined) return changed;
  }
  return undefined;
};
