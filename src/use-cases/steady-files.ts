import { isCardOver, rewritten } from '../domain/added-lines.ts';
import { err, ok } from '../domain/result.ts';
import { dayOfRun } from '../domain/retry-policy.ts';
import type { Result } from '../domain/result.ts';
import { sameBytes, sameWrite, withLineFeeds } from '../domain/steady-write.ts';
import type { Clock } from './ports/clock.ts';
import type { Files, FilesError } from './ports/files.ts';
import { placeAside } from './put-aside.ts';
import type { Repairs } from './repairs.ts';

// Where a copy of an old note goes that somebody wrote in, and the notes that are looked through for that.
export type KeepOld = { readonly clock: Clock; readonly kbRoot: string; readonly repairs: Repairs };

type Write = (path: string, held: string, content: string) => Promise<Result<void, FilesError>>;

// Only a note carries the time of its sync. Any other text, a state of many megabytes too, is compared
// as it is.
const isSame = (path: string, held: string, text: string): boolean => (path.endsWith('.md') ? sameWrite(held, text) : held === text);

// The write of a note that a repair makes again. A copy of the old one that cannot be made stops it. One is made also when
// the note stays the same with the words of a person, since a later write of it does not look for them. A repair can write a
// note more than one time: the converter writes its own note over a card before the new card comes. So an old note with
// words of a person is held till the source is done, and each write starts from it.
const createRepair = (files: Files, { clock, kbRoot, repairs }: KeepOld): Write => {
  // The same copy, made before, when neither the prune at the end of this run nor a later run deletes it. So a note that a repair looks at on each
  // day gets no copy on each day, and no old one stands for a new one and is deleted a moment later.
  const copyBefore = async (path: string, old: string): Promise<string | undefined> => {
    const folders = await files.listDirectoryNames(`${kbRoot}/_archive`);
    const today = dayOfRun(clock.nowIso());
    for (const folder of new Set([today, ...(folders.ok ? folders.value : [])])) {
      const copy = `${kbRoot}/_archive/${folder}/${path.slice(kbRoot.length + 1)}`;
      const there = await files.readText(copy);
      if (there.ok && there.value === old && (folder === today || (await repairs.staysInArchive(folder, copy)))) return copy;
    }
    return undefined;
  };
  const keep = async (path: string, old: string, isWritten: boolean): Promise<Result<void, FilesError>> => {
    const before = await copyBefore(path, old);
    if (before !== undefined) {
      // A run that was stopped between the copy and the write told nobody.
      if (isWritten) repairs.copied(before);
      return ok(undefined);
    }
    const copy = await placeAside({ files, clock, kbRoot }, path);
    const kept = await files.writeText(copy, old);
    if (kept.ok) repairs.copied(copy);
    return kept;
  };
  return async (path, held, content) => {
    const { note, isKept } = repairs.before(path) ?? { note: held, isKept: false };
    const old = withLineFeeds(note);
    const { text, keepsOld } = rewritten(old, content, repairs.reasons());
    if (keepsOld && !isKept) {
      const kept = await keep(path, note, !isSame(path, old, text));
      if (!kept.ok) return kept;
    }
    if (keepsOld || isCardOver(old, content)) repairs.remember(path, { note, isKept: keepsOld || isKept });
    return isSame(path, held, text) ? ok(undefined) : files.writeText(path, text);
  };
};

// Put between every sync and the disk. A note is written only when its text changed, not counting
// when it was synced, so it keeps the time of its last real change, and a file kept as bytes only
// when its bytes changed: a run that found nothing new changes no file. Markdown is written with line
// feeds alone, whatever the source sent. With `keepOld`, the notes that a repair names are looked through first.
export const withSteadyWrites = (files: Files, keepOld?: KeepOld): Files => {
  const repair = keepOld === undefined ? undefined : createRepair(files, keepOld);
  return {
    ...files,
    writeText: async (path, content) => {
      const text = path.endsWith('.md') ? withLineFeeds(content) : content;
      const held = await files.readText(path);
      if (held.ok && isSame(path, held.value, text)) return ok(undefined);
      if (repair === undefined || keepOld?.repairs.isNamed(path) !== true) return files.writeText(path, text);
      if (held.ok) return repair(path, held.value, text);
      // Nobody knows what somebody wrote in a note that the disk does not give now, so it stays for a later run.
      return held.error.kind === 'not-found' ? files.writeText(path, text) : err({ kind: 'write-failed', path, message: held.error.message });
    },
    writeBytes: async (path, bytes) => {
      const held = await files.readBytes(path);
      return held.ok && sameBytes(held.value, bytes) ? ok(undefined) : files.writeBytes(path, bytes);
    },
  };
};
