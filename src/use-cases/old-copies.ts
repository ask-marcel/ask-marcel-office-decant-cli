import type { Content } from '../domain/note-texts.ts';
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

export type OldCopies = (path: string, old: Content) => Promise<Result<OldCopy, FilesError>>;

export type OldCopiesDeps = {
  readonly files: Files;
  readonly clock: Clock;
  readonly kbRoot: string;
  readonly repairs: Pick<Repairs, 'staysInArchive'>;
};

// What a text shows for bytes that are not in its character set. The bytes say what a person wrote there, the text does not.
const LOST_SIGN = '\uFFFD';

// Copies a note, or another file by its bytes, as it is under the archive, before something else takes its place.
export const createOldCopies = ({ files, clock, kbRoot, repairs }: OldCopiesDeps): OldCopies => {
  // The bytes of a note that its text does not hold. A repair can hold a note that another text took the place of already:
  // then the bytes there are not of it.
  const bytesOf = async (path: string, old: string): Promise<Result<Content, FilesError>> => {
    if (!old.includes(LOST_SIGN)) return ok(old);
    const bytes = await files.readBytes(path);
    if (!bytes.ok) return bytes.error.kind === 'not-found' ? ok(old) : bytes;
    const isOther = new TextDecoder().decode(bytes.value) !== old || sameBytes(bytes.value, new TextEncoder().encode(old));
    return ok(isOther ? old : bytes.value);
  };
  const isCopy = async (copy: string, old: Content): Promise<boolean> => {
    if (typeof old === 'string') {
      const there = await files.readText(copy);
      return there.ok && there.value === old;
    }
    const there = await files.readBytes(copy);
    return there.ok && sameBytes(there.value, old);
  };
  // The same copy, made before, when neither the prune at the end of this run nor a later run deletes it. So a note that a
  // repair looks at on each day gets no copy on each day, and no old one stands for a new one and is deleted a moment later.
  const copyBefore = async (path: string, old: Content): Promise<string | undefined> => {
    const folders = await files.listDirectoryNames(`${kbRoot}/_archive`);
    const today = dayOfRun(clock.nowIso());
    for (const folder of new Set([today, ...(folders.ok ? folders.value : [])])) {
      const copy = `${kbRoot}/_archive/${folder}/${path.slice(kbRoot.length + 1)}`;
      if ((await isCopy(copy, old)) && (folder === today || (await repairs.staysInArchive(folder, copy)))) return copy;
    }
    return undefined;
  };
  return async (path, held) => {
    const whole = typeof held === 'string' ? await bytesOf(path, held) : ok(held);
    if (!whole.ok) return whole;
    const old = whole.value;
    const before = await copyBefore(path, old);
    if (before !== undefined) return ok({ copy: before, isNew: false });
    const copy = await placeAside({ files, clock, kbRoot }, path);
    const kept = typeof old === 'string' ? await files.writeText(copy, old) : await files.writeBytes(copy, old);
    return kept.ok ? ok({ copy, isNew: true }) : kept;
  };
};
