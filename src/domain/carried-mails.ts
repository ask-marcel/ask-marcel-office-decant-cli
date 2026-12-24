import { extensionOf } from './conversion-plan.ts';

// A mail that a saved mail carried: the file as it came, and the note made of it beside it.
export type CarriedMail = { readonly file: string; readonly note: string };

// An archive and the notes of the files it held. `list` is the note that names them all, beside the folder,
// which an archive of a mail or a chat has and one of a library does not.
export type UnpackedArchive = { readonly archive: string; readonly notes: ReadonlyArray<string>; readonly list?: string };

const MAILS: ReadonlySet<string | undefined> = new Set(['eml', 'msg']);

const splitPath = (path: string): { readonly folder: string; readonly name: string } => {
  const at = path.lastIndexOf('/');
  return { folder: path.slice(0, at), name: path.slice(at + 1) };
};

const isNote = (path: string): boolean => path.endsWith('.md');

export const carriedMailsIn = (files: ReadonlyArray<string>): ReadonlyArray<CarriedMail> => {
  const held = new Set(files);
  return [...held].filter((file) => MAILS.has(extensionOf(splitPath(file).name)) && held.has(`${file}.md`)).map((file) => ({ file, note: `${file}.md` }));
};

export const unpackedArchivesIn = (files: ReadonlyArray<string>): ReadonlyArray<UnpackedArchive> => {
  const held = new Set(files);
  const notes = [...held].filter(isNote);
  return [...held]
    .filter((file) => extensionOf(splitPath(file).name) === 'zip')
    .map((archive) => {
      const { folder, name } = splitPath(archive);
      const list = `${splitPath(folder).folder}/${name}.md`;
      return { archive, notes: notes.filter((note) => note.startsWith(`${folder}/`)), ...(held.has(list) ? { list } : {}) };
    });
};
