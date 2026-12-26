import { foldersOf, isNoteOf, namedIn } from '../domain/folder-owner.ts';
import type { FiledKind, Folders, NamedSource } from '../domain/folder-owner.ts';
import { sameIgnoringCase } from '../domain/kb-path.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { sourceKey } from '../domain/sync-state.ts';
import { peekAt } from './peek-at.ts';
import { STATE_FILE_NAME, refusedFolder, refusedState } from './state-file.ts';
import type { Files } from './ports/files.ts';
import type { PruneDisk } from './ports/prune-disk.ts';
import type { StepError } from './ports/step-error.ts';

// `recorded`: its record names the source. `own`: the record says nothing, and each note is of the source. `free`:
// nothing is there that can be of another one. `unknown`: files are there, and nothing says whose they are.
// `refused`: the disk does not give the record, and why.
export type Owner = 'recorded' | 'own' | 'free' | 'other' | 'unknown' | { readonly refused: StepError };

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
      const note = await peekAt(files, path);
      const isOwn = note.ok ? isNoteOf(source, note.value) : undefined;
      if (isOwn !== undefined) said.add(isOwn);
    }
    if (said.size === 1) return said.has(true) ? 'own' : 'other';
    return listed.value.every(({ path }) => path.slice(path.lastIndexOf('/') + 1).startsWith('.')) ? 'free' : silent;
  };
  return async (folder, source) => {
    const root = `${kbRoot}/${folder}`;
    const state = await files.readText(`${root}/${STATE_FILE_NAME}`);
    if (!state.ok) return state.error.kind === 'not-found' ? byNotes(root, source, 'free') : { refused: refusedState(state.error) };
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

type Owned = { readonly folder: string; readonly owner: Owner };

// The folder, and each other one whose name differs in the case of letters only: Windows and macOS take them for one.
const ownersOf = async (deps: PlaceDeps, ownerOf: OwnerOf, source: NamedSource, folder: string): Promise<ReadonlyArray<Owned>> => {
  const first = { folder, owner: await ownerOf(folder, source) };
  if (first.owner === 'recorded') return [first];
  const [parent, name] = [folder.slice(0, folder.lastIndexOf('/')), folder.slice(folder.lastIndexOf('/') + 1)];
  const listed = await deps.files.listDirectoryNames(`${deps.kbRoot}/${parent}`);
  if (!listed.ok) return listed.error.kind === 'not-found' ? [first] : [first, { folder: parent, owner: { refused: refusedFolder(listed.error) } }];
  const others = listed.value.filter((one) => one !== name && sameIgnoringCase(one, name)).map((one) => `${parent}/${one}`);
  return [first, ...(await Promise.all(others.map(async (one) => ({ folder: one, owner: await ownerOf(one, source) }))))];
};

// Each folder that can be the one of the source, looked at one time.
type Seen = { readonly inPlain: ReadonlyArray<Owned>; readonly inSecond: ReadonlyArray<Owned>; readonly held: string | undefined };

const look = async (deps: PlaceDeps, ownerOf: OwnerOf, source: NamedSource, { plain, suffixed }: Folders): Promise<Seen> => {
  const heldIn = (owned: ReadonlyArray<Owned>): string | undefined => owned.find(({ owner }) => owner === 'recorded')?.folder;
  const inPlain = await ownersOf(deps, ownerOf, source, plain);
  const held = heldIn(inPlain);
  if (held !== undefined) return { inPlain, inSecond: [], held };
  const inSecond = await ownersOf(deps, ownerOf, source, suffixed);
  return { inPlain, inSecond, held: heldIn(inSecond) };
};

const refusalIn = (owned: ReadonlyArray<Owned>): { readonly folder: string; readonly refused: StepError } | undefined =>
  owned.flatMap(({ folder, owner }) => (typeof owner === 'object' ? [{ folder, refused: owner.refused }] : []))[0];

// The folder whose record names the source, by the name it was filed under. Nothing when none does. One that the disk
// refuses can be the one: who reads it says why it cannot, or finds another id in it. No source is written by this answer.
export const heldFolder = async (deps: PlaceDeps, source: NamedSource, folders: Folders): Promise<string | undefined> => {
  if (deps.ownerOf === undefined) return folders.plain;
  const { inPlain, inSecond, held } = await look(deps, deps.ownerOf, source, folders);
  return held ?? refusalIn([...inSecond, ...inPlain])?.folder;
};

// The folder of a source that has none yet: the plain one when it is nobody's, or its second one.
const newFolder = async (kbRoot: string, name: string, { inPlain, inSecond }: Seen, { plain, suffixed }: Folders, isGone: IsGone): Promise<Result<string, StepError>> => {
  const [other, unknown, own] = (['other', 'unknown', 'own'] as const).map((who) => inPlain.find(({ owner }) => owner === who)?.folder);
  if (other === undefined) return unknown === undefined ? ok(own ?? plain) : unknownOwner(`${kbRoot}/${unknown}`, name);
  if (await isGone(other)) return ok(other);
  return inSecond.some(({ owner }) => owner === 'other') ? taken(`${kbRoot}/${suffixed}`, name) : ok(suffixed);
};

// The folder whose record names the source, for one that is written. Nothing when none does, and none while the disk refuses one.
export const recordedFolder = async (deps: PlaceDeps, source: NamedSource & { readonly kind: FiledKind }): Promise<Result<string | undefined, StepError>> => {
  const folders = foldersOf(source);
  if (deps.ownerOf === undefined) return ok(folders.plain);
  const { inPlain, inSecond, held } = await look(deps, deps.ownerOf, source, folders);
  const refusal = held === undefined ? refusalIn([...inPlain, ...inSecond]) : undefined;
  return refusal === undefined ? ok(held) : err(refusal.refused);
};

// Tells that the source which has a folder does not exist any more.
export type IsGone = (folder: string) => Promise<boolean>;

// The folder that a source is written into: the one that is its own, or a new one. None while the disk refuses a record
// that can be of this source or of another one.
export const folderFor = async (deps: PlaceDeps, source: NamedSource, folders: Folders, isGone: IsGone = async () => false): Promise<Result<string, StepError>> => {
  if (deps.ownerOf === undefined) return ok(folders.plain);
  const seen = await look(deps, deps.ownerOf, source, folders);
  if (seen.held !== undefined) return ok(seen.held);
  const refusal = refusalIn([...seen.inPlain, ...seen.inSecond]);
  return refusal === undefined ? newFolder(deps.kbRoot, source.name, seen, folders, isGone) : err(refusal.refused);
};
