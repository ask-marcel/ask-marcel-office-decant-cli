import { foldersOf } from '../domain/folder-owner.ts';
import type { FiledKind, NamedSource } from '../domain/folder-owner.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import { sourceLabel } from '../domain/sync-state.ts';
import { folderFor } from './folder-owner.ts';
import type { PlaceDeps } from './folder-owner.ts';
import type { Files } from './ports/files.ts';
import type { StepError } from './ports/step-error.ts';
import { STATE_FILE_NAME } from './state-file.ts';
import type { SourceRun } from './sync-site.ts';

export type PlaceSourceDeps = PlaceDeps & { readonly files: Pick<Files, 'listDirectoryNames' | 'exists'> };

type Sync<I> = (input: I) => Promise<Result<SourceRun, StepError>>;

export type Placing<I> = {
  readonly sourceOf: (input: I) => NamedSource & { readonly kind: FiledKind };
  readonly into: (input: I, folder: string) => I | Promise<I>;
  // Whether the source that has the folder does not exist any more. Absent, it does.
  readonly isGone?: (folder: string) => Promise<boolean>;
};

// Added to what the report and the screen say of a source.
export const withLine = (run: SourceRun, line: string): SourceRun => {
  const under = (said: string | undefined, gap: string): string => [line, said].filter((one) => one !== undefined).join(gap);
  return { ...run, notes: { ...run.notes, putAside: under(run.notes.putAside, '\n\n') }, remark: under(run.remark, '\n') };
};

// Two sources of a kind can have one name. Each is written into the folder that its record names, and a new one whose name
// is taken into a second folder, which is said one time.
export const createPlaceSource =
  (deps: PlaceSourceDeps) =>
  <I>({ sourceOf, into, isGone }: Placing<I>, sync: Sync<I>): Sync<I> =>
  async (input) => {
    const source = sourceOf(input);
    const folders = foldersOf(source);
    const folder = await folderFor(deps, source, folders, isGone);
    if (!folder.ok) return folder;
    const state = await deps.files.exists(`${deps.kbRoot}/${folder.value}/${STATE_FILE_NAME}`);
    const run = await sync(await into(input, folder.value));
    const isNew = folder.value === folders.suffixed && state.ok && !state.value;
    if (!run.ok || !isNew) return run;
    return ok(withLine(run.value, `Another source has the name ${sourceLabel(source)}, so this one has a folder of its own: ${folder.value}.`));
  };
