import { isNoteOf, namedIn } from '../domain/folder-owner.ts';
import type { Folders, NamedSource } from '../domain/folder-owner.ts';
import { sameIgnoringCase } from '../domain/kb-path.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { sourceKey } from '../domain/sync-state.ts';
import { STATE_FILE_NAME } from './state-file.ts';
import type { Files } from './ports/files.ts';
import type { PruneDisk } from './ports/prune-disk.ts';
import type { StepError } from './ports/step-error.ts';

// `recorded`: its record names the source. `own`: the record says nothing, and each note is of the source. `free`:
// nothing is there that can be of another one. `unknown`: files are there, and nothing says whose they are. `refused`:
// the disk does not give the record.
export type Owner = 'recorded' | 'own' | 'free' | 'other' | 'unknown' | 'refused';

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
    if (!state.ok) return state.error.kind === 'not-found' ? byNotes(root, source, 'free') : 'refused';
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

const taken = (path: string, name: string): Result<never, StepError> =>
  stop(`${path} holds the files of another source with the name ${name}. Nothing was written there. To go on, ${wayOut(path, name)}`);

export type PlaceDeps = { readonly ownerOf?: OwnerOf; readonly files: Pick<Files, 'listDirectoryNames'>; readonly kbRoot: string };

// The folder, and each other one whose name differs in the case of letters only: Windows and macOS take them for one.
const alike = async ({ files, kbRoot }: PlaceDeps, folder: string): Promise<ReadonlyArray<string>> => {
  const [parent, name] = [folder.slice(0, folder.lastIndexOf('/')), folder.slice(folder.lastIndexOf('/') + 1)];
  const listed = await files.listDirectoryNames(`${kbRoot}/${parent}`);
  const others = listed.ok ? listed.value.filter((one) => one !== name && sameIgnoringCase(one, name)) : [];
  return [folder, ...others.map((one) => `${parent}/${one}`)];
};

type Owned = { readonly folder: string; readonly owner: Owner };

const ownersOf = async (deps: PlaceDeps, ownerOf: OwnerOf, source: NamedSource, folder: string): Promise<ReadonlyArray<Owned>> => {
  const first = await ownerOf(folder, source);
  if (first === 'recorded') return [{ folder, owner: first }];
  const [, ...others] = await alike(deps, folder);
  return [{ folder, owner: first }, ...(await Promise.all(others.map(async (one) => ({ folder: one, owner: await ownerOf(one, source) }))))];
};

const recordedIn = (owned: ReadonlyArray<Owned>): string | undefined => owned.find(({ owner }) => owner === 'recorded')?.folder;

// The folder whose record names the source, by the name it was filed under. Nothing when none does.
export const heldFolder = async (deps: PlaceDeps, source: NamedSource, { plain, suffixed }: Folders): Promise<string | undefined> => {
  const { ownerOf } = deps;
  if (ownerOf === undefined) return plain;
  const inPlain = await ownersOf(deps, ownerOf, source, plain);
  const held = recordedIn(inPlain);
  if (held !== undefined) return held;
  const inSecond = await ownersOf(deps, ownerOf, source, suffixed);
  // One that the disk refuses can be the one: who reads it says why it cannot.
  return recordedIn(inSecond) ?? [...inSecond, ...inPlain].find(({ owner }) => owner === 'refused')?.folder;
};

// The folder of a source that has none yet: the plain one when it is nobody's, or its second one.
const newFolder = async (deps: PlaceDeps, ownerOf: OwnerOf, source: NamedSource, { plain, suffixed }: Folders, isGone: IsGone): Promise<Result<string, StepError>> => {
  const inPlain = await ownersOf(deps, ownerOf, source, plain);
  const [other, unknown, own] = (['other', 'unknown', 'own'] as const).map((who) => inPlain.find(({ owner }) => owner === who)?.folder);
  if (other === undefined) return unknown === undefined ? ok(own ?? plain) : unknownOwner(`${deps.kbRoot}/${unknown}`, source.name);
  if (await isGone(other)) return ok(other);
  return (await ownerOf(suffixed, source)) === 'other' ? taken(`${deps.kbRoot}/${suffixed}`, source.name) : ok(suffixed);
};

// Tells that the source which has a folder does not exist any more.
export type IsGone = (folder: string) => Promise<boolean>;

// The folder that a source is written into: the one that is its own, or a new one.
export const folderFor = async (deps: PlaceDeps, source: NamedSource, folders: Folders, isGone: IsGone = async () => false): Promise<Result<string, StepError>> => {
  const { ownerOf } = deps;
  if (ownerOf === undefined) return ok(folders.plain);
  const held = await heldFolder(deps, source, folders);
  return held === undefined ? newFolder(deps, ownerOf, source, folders, isGone) : ok(held);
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
