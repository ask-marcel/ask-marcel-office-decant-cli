import type { DriveItem } from '../domain/drive-item.ts';
import { disambiguateSegment, idHash, safeSegment } from '../domain/kb-path.ts';
import { readableReason, skipReason } from '../domain/report.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { ConvertFile } from './convert-file.ts';
import { noteOf } from './get-file.ts';
import type { Got } from './get-file.ts';
import type { LocalFiles, LocalPath } from './ports/local-files.ts';
import type { StepError } from './ports/step-error.ts';

// One file of the disk, where `get-file.ts` takes a file of a library. It goes through the same
// conversion, so its note has the same shape, under `Picked`, which holds no state.
export const PICKED_LOCAL = 'Picked/Local';

// What a note says it came from. The path of the disk holds the name of the person who signed in to
// the computer, so the note keeps only the name of the file.
const LOCAL_SOURCE = 'local file';

// The causes that a person can correct before any work: `ask-marcel-office-sync get` ends with exit code 2 for them.
export const REFUSED_PATHS: ReadonlySet<string> = new Set(['inside-export-folder', 'folder']);

export type GetLocalDeps = {
  readonly local: LocalFiles;
  // The conversion of one file of the disk, which reads that file and makes no Graph call.
  readonly convertFor: (path: string) => ConvertFile;
  readonly kbRoot: string;
};

export type GetLocalInput = { readonly path: string; readonly maxBytes: number };

export type GetLocal = (input: GetLocalInput) => Promise<Result<Got, StepError>>;

const failed = (step: string, cause: string, message: string): Result<never, StepError> => err({ step, cause, message });

type Found = { readonly size: number; readonly modified: string };

const found = async (deps: GetLocalDeps, path: LocalPath): Promise<Result<Found, StepError>> => {
  if (path.inExport) return failed('readFile', 'inside-export-folder', 'this file is inside the export folder: give a file outside it');
  const entry = await deps.local.stat(path.full);
  if (!entry.ok) return failed('readFile', entry.error.kind, entry.error.message);
  if (entry.value.kind === 'missing') return failed('readFile', 'not-found', 'no file is at this path');
  return entry.value.kind === 'folder' ? failed('readFile', 'folder', 'this path is a folder: give the path of one file') : ok(entry.value);
};

const itemOf = (name: string, file: Found): DriveItem => ({
  id: 'local',
  name,
  kind: 'file',
  size: file.size,
  path: name,
  lastModified: file.modified,
  cTag: '',
  webUrl: LOCAL_SOURCE,
});

// Named with a hash of its folder, so the same file lands on the same path each time, and two files
// of one name from two folders land on two paths.
export const createGetLocal =
  (deps: GetLocalDeps): GetLocal =>
  async (input) => {
    const path = deps.local.locate(input.path, deps.kbRoot);
    const file = await found(deps, path);
    if (!file.ok) return file;
    const item = itemOf(path.name, file.value);
    const asName = disambiguateSegment(safeSegment(item.name), idHash(path.folder));
    const placed = { into: `${deps.kbRoot}/${PICKED_LOCAL}`, asName };
    const outcome = await deps.convertFor(path.full)({ item, driveId: 'local', site: 'Picked', library: 'Local', maxBytes: input.maxBytes, ...placed });
    if (outcome.kind === 'failed') return failed('convert', 'failed', readableReason(outcome.reason));
    if (outcome.kind === 'skipped') return failed('convert', outcome.reason, skipReason(outcome.reason, input.maxBytes, item.name));
    return ok({ path: noteOf(outcome.primary, outcome.outputs) });
  };
