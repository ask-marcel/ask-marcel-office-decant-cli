import { nameCopies, planFile } from '../domain/conversion-plan.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import { libraryFolderOf, officeDocumentOf } from '../domain/get-target.ts';
import type { OfficeDocument } from '../domain/get-target.ts';
import { disambiguateSegment, fitSegment, idHash, safeRelPath, safeSegment } from '../domain/kb-path.ts';
import { readableReason, skipReason } from '../domain/report.ts';
import { lacksRefusedPart } from '../domain/retry-policy.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { ConvertFile, ConvertOutcome, Placement } from './convert-file.ts';
import type { DriveReader, DriveReaderError, ItemRef } from './ports/drive-reader.ts';
import type { StepError } from './ports/step-error.ts';

// One file, asked for by its address, where a sync takes a whole library. It lands under `Picked`,
// which holds no state: a folder with a state file is a synced source, and the next `update` would
// then sync the whole library the file came from.
export const PICKED_FILES = 'Picked/Files';

// The note of what was fetched, for the caller to read next, and what the source refused of the file.
export type Got = { readonly path: string; readonly lost?: string };

export type GetFileDeps = {
  readonly drive: Pick<DriveReader, 'fromLink' | 'filesNamed' | 'item'>;
  readonly convertFile: ConvertFile;
  readonly kbRoot: string;
  // How long a path may be as ask-marcel-office-sync writes it. Absent, a file keeps its folders whatever their depth.
  readonly pathBudget?: number;
};

export type GetFileInput = { readonly url: string; readonly maxBytes: number };

export type GetFile = (input: GetFileInput) => Promise<Result<Got, StepError>>;

const failed = (step: string, cause: string, message: string): Result<never, StepError> => err({ step, cause, message });

// What Graph calls the top of a drive, whatever the library is named.
const ROOT_ITEM = 'root';
const HASH_LENGTH = 10;

// The site and the library, read off the address of the top of the drive, so two files of one name
// in two libraries do not land on each other. A drive whose top cannot be read still gets a folder
// of its own, named from its id.
const folderOf = async (deps: GetFileDeps, driveId: string): Promise<string> => {
  const top = await deps.drive.item({ driveId, itemId: ROOT_ITEM });
  return (top.ok ? libraryFolderOf(top.value.webUrl) : undefined) ?? `drive-${idHash(driveId).slice(0, HASH_LENGTH)}`;
};

// What stands for the whole file when the conversion names it (the folder of an archive), else the
// markdown among what the conversion wrote, or the first file when it wrote none.
const noteOf = (primary: string | undefined, outputs: ReadonlyArray<string>): string => primary ?? outputs.find((path) => path.endsWith('.md')) ?? outputs[0] ?? '';

// A get asks one time, so what was refused is said now: no later run brings it.
export const gotOf = (outcome: Extract<ConvertOutcome, { readonly kind: 'converted' }>): Got => ({
  path: noteOf(outcome.primary, outcome.outputs),
  ...(outcome.lost !== undefined && lacksRefusedPart(outcome.lost) ? { lost: outcome.lost } : {}),
});

// How many times the kind of the file writes its name along one path. The size plays no part: a file
// too large is refused by the conversion, which says so.
const copiesOf = (item: DriveItem): number => {
  const decision = planFile({ name: item.name, size: 0 }, 0);
  return decision.kind === 'process' ? nameCopies(decision.route) : 1;
};

// Under its folders, as a sync puts it, while the name goes there whole. In folders so deep that the
// name would be cut, directly under the library folder: the name is what a reader looks for. It is
// marked with a hash of its folders there, so two files of one name from two folders stay apart.
const placementOf = (deps: GetFileDeps, item: DriveItem, libraryRoot: string): Placement => {
  const folders = item.path.split('/').slice(0, -1);
  const dir = folders.length === 0 ? libraryRoot : `${libraryRoot}/${safeRelPath(folders)}`;
  const name = safeSegment(item.name);
  if (fitSegment(dir, name, deps.pathBudget, copiesOf(item)) === name) return { libraryRoot };
  return { into: libraryRoot, asName: disambiguateSegment(name, idHash(folders.join('/'))) };
};

type Found = { readonly ref: ItemRef; readonly item: DriveItem };

// How many files of one name are read to find the one an Office address names.
const NAMESAKES = 25;

const NOT_FOUND = 'no file was found for this Office address: give the address from Copy link in SharePoint or OneDrive';

// The file an Office address names, among the files of its name: the one whose own address holds the
// same document id. A namesake that cannot be read is passed over, since it is not the one asked for.
const namedBy = async (deps: GetFileDeps, document: OfficeDocument): Promise<Result<Found, StepError>> => {
  const namesakes = await deps.drive.filesNamed(document.name);
  if (!namesakes.ok) return failed('resolveAddress', namesakes.error.kind, namesakes.error.message);
  for (const ref of namesakes.value.slice(0, NAMESAKES)) {
    const item = await deps.drive.item(ref);
    if (item.ok && officeDocumentOf(item.value.webUrl)?.id === document.id) return ok({ ref, item: item.value });
  }
  return failed('resolveAddress', 'not-found', NOT_FOUND);
};

// Graph refuses an address in the same words whether no file is there or the user may not open it,
// and the words are its own. A sentence a user can act on comes first, and Graph's words stay after
// it, so a report to the maintainer still carries the code.
const unresolved = (error: DriveReaderError): Result<never, StepError> =>
  failed(
    'resolveAddress',
    error.kind,
    error.kind === 'permanent' ? `no file is at this address, or you cannot open it: check the address, or ask its owner for access (Graph: ${error.message})` : error.message
  );

// Graph resolves a sharing link and the address a file sits at. The address Office gives a document
// it does not, so that one is followed by the name and the id it carries.
const find = async (deps: GetFileDeps, url: string): Promise<Result<Found, StepError>> => {
  const ref = await deps.drive.fromLink(url);
  const document = officeDocumentOf(url);
  if (!ref.ok) return document === undefined ? unresolved(ref.error) : namedBy(deps, document);
  const item = await deps.drive.item(ref.value);
  return item.ok ? ok({ ref: ref.value, item: item.value }) : failed('readFile', item.error.kind, item.error.message);
};

export const createGetFile =
  (deps: GetFileDeps): GetFile =>
  async (input) => {
    const located = await find(deps, input.url);
    if (!located.ok) return located;
    const { ref, item } = located.value;
    if (item.kind !== 'file') return failed('readFile', 'not-a-file', 'this address is a folder: give the address of one file');
    const folder = await folderOf(deps, ref.driveId);
    const placed = placementOf(deps, item, `${deps.kbRoot}/${PICKED_FILES}/${folder}`);
    const outcome = await deps.convertFile({ item, driveId: ref.driveId, site: 'Picked', library: folder, maxBytes: input.maxBytes, ...placed });
    if (outcome.kind === 'failed') return failed('convert', 'failed', readableReason(outcome.reason));
    if (outcome.kind === 'skipped') return failed('convert', outcome.reason, skipReason(outcome.reason, input.maxBytes, item.name));
    return ok(gotOf(outcome));
  };
