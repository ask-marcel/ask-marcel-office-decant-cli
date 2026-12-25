import { isCardOver, isOfCard, rewritten } from '../domain/added-lines.ts';
import type { Rewritten } from '../domain/added-lines.ts';
import { err, ok } from '../domain/result.ts';
import { dayOfRun } from '../domain/retry-policy.ts';
import type { Result } from '../domain/result.ts';
import { sameBytes, sameWrite, withLineFeeds } from '../domain/steady-write.ts';
import type { Clock } from './ports/clock.ts';
import type { Files, FilesError } from './ports/files.ts';
import { placeAside } from './put-aside.ts';
import type { Repairs } from './repairs.ts';
import type { UnrecordedNotes } from './unrecorded-notes.ts';

// Where a copy of an old note goes that somebody wrote in, and the notes that are looked through for that: those that a repair
// names, and with `unrecorded` those that no record names.
export type KeepOld = { readonly clock: Clock; readonly kbRoot: string; readonly repairs: Repairs; readonly unrecorded?: UnrecordedNotes };

type Write = (path: string, held: string, content: string) => Promise<Result<void, FilesError>>;

// The one place that says which note is written over with no look at it: one with a text that is safe, by a record.
// `before` holds what a write of this run found, and then each later one starts from that.
const isFree = (repairs: Repairs, path: string, held: string): boolean => repairs.before(path) === undefined && repairs.isSafe(path, held);

// Only a note carries the time of its sync. Any other text, a state of many megabytes too, is compared
// as it is.
const isSame = (path: string, held: string, text: string): boolean => (path.endsWith('.md') ? sameWrite(held, text) : held === text);

// Whether a new text that agrees with the old note says that nobody wrote in it. The text of a card is read back from the
// disk, so it can hold the words of a person itself: it says so only when what was there before is safe.
const isProof = (repairs: Repairs, path: string, held: string, content: string): boolean => !isOfCard(content) || repairs.isSafe(path, held);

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
  // Writes the text, and says that it is safe when a copy has the words, or when there are none. Lines that go below the
  // new text are always in a copy too.
  const put = async (path: string, held: string, content: string, { text, keepsOld: isCopied }: Rewritten): Promise<Result<void, FilesError>> => {
    const isSafe = isCopied || isProof(repairs, path, held, content);
    const isThere = isSame(path, held, text);
    const written = isThere ? ok(undefined) : await files.writeText(path, text);
    if (written.ok && isSafe) repairs.makeSafe(path, isThere ? held : text);
    return written;
  };
  return async (path, held, content) => {
    const { note, isKept } = repairs.before(path) ?? { note: held, isKept: false };
    const old = withLineFeeds(note);
    const { text, keepsOld } = rewritten(old, content, repairs.reasons(), repairs.names());
    if (keepsOld && !isKept) {
      const kept = await keep(path, note, !isSame(path, old, text));
      if (!kept.ok) return kept;
    }
    const isCopied = keepsOld || isKept;
    if (keepsOld || isCardOver(old, content)) repairs.remember(path, { note, isKept: isCopied });
    return put(path, held, content, { text, keepsOld: isCopied });
  };
};

// Put between every sync and the disk. A note is written only when its text changed, not counting
// when it was synced, so it keeps the time of its last real change, and a file kept as bytes only
// when its bytes changed: a run that found nothing new changes no file. Markdown is written with line
// feeds alone, whatever the source sent. With `keepOld`, the notes that a repair names, and those that no
// record names, are looked through first.
//
// Nobody knows what is in a file that the disk did not give, so nothing takes its place in the same run, also when a later
// read works: the sync that looked at it took it for one that says nothing. That write is refused, whatever its reason is,
// and the next run makes it. A state that this run has read or written before is known, so its next save is made: one refused
// look at it does not stop each later save.
export const withSteadyWrites = (files: Files, keepOld?: KeepOld): Files => {
  const unrecorded = keepOld?.unrecorded;
  const repairs = keepOld?.repairs;
  const repair = keepOld === undefined ? undefined : createRepair(files, keepOld);
  const unread = new Map<string, string>();
  const known = new Set<string>();
  // What is there now, with a note of each file that is there and that the disk does not give.
  const look: Files['readText'] = async (path) => {
    const read = await files.readText(path);
    if (!read.ok && read.error.kind === 'not-found') unread.delete(path);
    if (read.ok && !path.endsWith('.md')) known.add(path);
    if (!read.ok && read.error.kind !== 'not-found' && !known.has(path)) unread.set(path, read.error.message);
    return read;
  };
  const isSafeAfter = (path: string, held: string | undefined, text: string): boolean =>
    repairs !== undefined && path.endsWith('.md') && (held === undefined || isProof(repairs, path, held, text));
  // A write with nothing to look for.
  const plain = async (path: string, held: string | undefined, text: string): Promise<Result<void, FilesError>> => {
    const isSafe = isSafeAfter(path, held, text);
    const written = await files.writeText(path, text);
    if (written.ok && !path.endsWith('.md')) known.add(path);
    if (written.ok && isSafe) repairs?.makeSafe(path, text);
    return written;
  };
  const over: Write = async (path, held, text) => {
    if (isSame(path, held, text)) {
      if (isSafeAfter(path, held, text)) repairs?.makeSafe(path, held);
      return ok(undefined);
    }
    if (repair === undefined || repairs === undefined || isFree(repairs, path, held)) return plain(path, held, text);
    const isLookedThrough = repairs.isNamed(path) || (await unrecorded?.isUnrecorded(path)) === true;
    return isLookedThrough ? repair(path, held, text) : plain(path, held, text);
  };
  const put = async (path: string, held: Awaited<ReturnType<Files['readText']>>, text: string): Promise<Result<void, FilesError>> => {
    if (held.ok) return over(path, held.value, text);
    return plain(path, held.error.kind === 'not-found' ? undefined : '', text);
  };
  return {
    ...files,
    readText: look,
    writeText: async (path, content) => {
      const text = path.endsWith('.md') ? withLineFeeds(content) : content;
      const held = await look(path);
      const refused = unread.get(path);
      if (refused !== undefined) return err({ kind: 'write-failed', path, message: refused });
      const written = await put(path, held, text);
      if (written.ok) unrecorded?.made(path);
      return written;
    },
    writeBytes: async (path, bytes) => {
      const held = await files.readBytes(path);
      return held.ok && sameBytes(held.value, bytes) ? ok(undefined) : files.writeBytes(path, bytes);
    },
    move: async (from, to) => {
      const moved = await files.move(from, to);
      if (moved.ok) unrecorded?.made(to);
      return moved;
    },
  };
};
