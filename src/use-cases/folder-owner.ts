import { isNoteOf, namedIn } from '../domain/folder-owner.ts';
import type { NamedSource } from '../domain/folder-owner.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { sourceKey } from '../domain/sync-state.ts';
import { STATE_FILE_NAME } from './state-file.ts';
import type { Files } from './ports/files.ts';
import type { PruneDisk } from './ports/prune-disk.ts';
import type { StepError } from './ports/step-error.ts';

// `recorded`: its record names the source. `own`: the record says nothing, and each note is of the source. `free`:
// nothing is there that can be of another one. `unknown`: files are there, and nothing says whose they are.
export type Owner = 'recorded' | 'own' | 'free' | 'other' | 'unknown';

export type OwnerOf = (folder: string, source: NamedSource) => Promise<Owner>;

export type FolderOwnerDeps = { readonly files: Pick<Files, 'readText'>; readonly tree: PruneDisk['tree']; readonly kbRoot: string };

export const createOwnerOf = ({ files, tree, kbRoot }: FolderOwnerDeps): OwnerOf => {
  // `silent` is the answer when the notes do not agree, or when none of them says it.
  const byNotes = async (root: string, source: NamedSource, silent: Owner): Promise<Owner> => {
    const listed = await tree(root);
    if (!listed.ok) return silent;
    const notes = listed.value.filter(({ path }) => path.endsWith('.md'));
    const said = new Set<boolean>();
    for (const { path } of notes) {
      const note = await files.readText(path);
      const isOwn = note.ok ? isNoteOf(source, note.value) : undefined;
      if (isOwn !== undefined) said.add(isOwn);
    }
    if (said.size === 1) return said.has(true) ? 'own' : 'other';
    return listed.value.every(({ path }) => path.slice(path.lastIndexOf('/') + 1).startsWith('.')) ? 'free' : silent;
  };
  return async (folder, source) => {
    const root = `${kbRoot}/${folder}`;
    const state = await files.readText(`${root}/${STATE_FILE_NAME}`);
    // One that the disk refuses is told by the sync itself, which then changes nothing.
    if (!state.ok) return state.error.kind === 'not-found' ? byNotes(root, source, 'free') : 'recorded';
    const named = namedIn(folder, state.value);
    if (named === undefined) return byNotes(root, source, 'unknown');
    return named === sourceKey(source) ? 'recorded' : 'other';
  };
};

// Each message is a whole sentence for the person who reads it.
const stop = (message: string): Result<never, StepError> => err({ step: 'placeSource', cause: 'choose-again', message });

const wayOut = (path: string, name: string): string => `move the folder ${path} out of your copy, then choose ${name} again.`;

const unknownOwner = (path: string, name: string): Result<never, StepError> =>
  stop(`${path}/${STATE_FILE_NAME} is damaged, and nothing says any more whose files are in this folder. Nothing was written there. To go on, ${wayOut(path, name)}`);

// The folder of a source whose kind has a second folder for a source of the same name.
export const folderFor = async (
  { ownerOf, kbRoot }: { readonly ownerOf?: OwnerOf; readonly kbRoot: string },
  source: NamedSource,
  { plain, suffixed }: { readonly plain: string; readonly suffixed: string }
): Promise<Result<string, StepError>> => {
  if (ownerOf === undefined) return ok(plain);
  const owner = await ownerOf(plain, source);
  if (owner === 'recorded') return ok(plain);
  if (owner === 'other' || (await ownerOf(suffixed, source)) === 'recorded') return ok(suffixed);
  return owner === 'unknown' ? unknownOwner(`${kbRoot}/${plain}`, source.name) : ok(plain);
};

// Whether a source of a kind with one folder for each name can use it. `isGone` tells of the one that has it now.
export const mayUse = async (
  { ownerOf, kbRoot }: { readonly ownerOf: OwnerOf; readonly kbRoot: string },
  source: NamedSource,
  folder: string,
  isGone: () => Promise<boolean> = async () => false
): Promise<Result<void, StepError>> => {
  const owner = await ownerOf(folder, source);
  const path = `${kbRoot}/${folder}`;
  if (owner === 'unknown') return unknownOwner(path, source.name);
  if (owner !== 'other' || (await isGone())) return ok(undefined);
  return stop(
    `${path} holds the files of another source with the name ${source.name}. Nothing was written there. Give this one another name in Microsoft 365, then choose it again. If the other one does not exist any more, ${wayOut(path, source.name)}`
  );
};
