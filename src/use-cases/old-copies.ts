import { dayOfRun } from '../domain/retry-policy.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { sameBytes } from '../domain/steady-write.ts';
import type { Clock } from './ports/clock.ts';
import type { Files, FilesError } from './ports/files.ts';
import { placeAside } from './put-aside.ts';
import type { Repairs } from './repairs.ts';

// Where the copy of an old note is, and whether this call made it.
export type OldCopy = { readonly copy: string; readonly isNew: boolean };

export type OldCopies = (path: string, old: string) => Promise<Result<OldCopy, FilesError>>;

export type OldCopiesDeps = {
  readonly files: Files;
  readonly clock: Clock;
  readonly kbRoot: string;
  readonly repairs: Pick<Repairs, 'staysInArchive'>;
};

// What a text shows for bytes that are not in its character set. The bytes say what a person wrote there, the text does not.
const LOST_SIGN = '\uFFFD';

// Whether a copy of this note is under the archive and stays there: neither the prune at the end of this run nor a later one
// deletes it.
export const hasOldCopy = async ({ files, clock, kbRoot, repairs }: OldCopiesDeps, path: string): Promise<boolean> => {
  const folders = await files.listDirectoryNames(`${kbRoot}/_archive`);
  const today = dayOfRun(clock.nowIso());
  for (const folder of new Set([today, ...(folders.ok ? folders.value : [])])) {
    const copy = `${kbRoot}/_archive/${folder}/${path.slice(kbRoot.length + 1)}`;
    const there = await files.exists(copy);
    if (there.ok && there.value && (folder === today || (await repairs.staysInArchive(folder, copy)))) return true;
  }
  return false;
};

// Copies a note as it is under the archive, before something else takes its place.
export const createOldCopies = ({ files, clock, kbRoot, repairs }: OldCopiesDeps): OldCopies => {
  // The bytes of a note that its text does not hold. A repair can hold a note that another text took the place of already:
  // then the bytes there are not of it.
  const bytesOf = async (path: string, old: string): Promise<Result<Uint8Array | undefined, FilesError>> => {
    if (!old.includes(LOST_SIGN)) return ok(undefined);
    const bytes = await files.readBytes(path);
    if (!bytes.ok) return bytes.error.kind === 'not-found' ? ok(undefined) : bytes;
    const isOther = new TextDecoder().decode(bytes.value) !== old || sameBytes(bytes.value, new TextEncoder().encode(old));
    return ok(isOther ? undefined : bytes.value);
  };
  const isCopy = async (copy: string, old: string, bytes: Uint8Array | undefined): Promise<boolean> => {
    if (bytes === undefined) {
      const there = await files.readText(copy);
      return there.ok && there.value === old;
    }
    const there = await files.readBytes(copy);
    return there.ok && sameBytes(there.value, bytes);
  };
  // The same copy, made before, when neither the prune at the end of this run nor a later run deletes it. So a note that a
  // repair looks at on each day gets no copy on each day, and no old one stands for a new one and is deleted a moment later.
  const copyBefore = async (path: string, old: string, bytes: Uint8Array | undefined): Promise<string | undefined> => {
    const folders = await files.listDirectoryNames(`${kbRoot}/_archive`);
    const today = dayOfRun(clock.nowIso());
    for (const folder of new Set([today, ...(folders.ok ? folders.value : [])])) {
      const copy = `${kbRoot}/_archive/${folder}/${path.slice(kbRoot.length + 1)}`;
      if ((await isCopy(copy, old, bytes)) && (folder === today || (await repairs.staysInArchive(folder, copy)))) return copy;
    }
    return undefined;
  };
  return async (path, old) => {
    const bytes = await bytesOf(path, old);
    if (!bytes.ok) return bytes;
    const before = await copyBefore(path, old, bytes.value);
    if (before !== undefined) return ok({ copy: before, isNew: false });
    const copy = await placeAside({ files, clock, kbRoot }, path);
    const kept = bytes.value === undefined ? await files.writeText(copy, old) : await files.writeBytes(copy, bytes.value);
    return kept.ok ? ok({ copy, isNew: true }) : kept;
  };
};
