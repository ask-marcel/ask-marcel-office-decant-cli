import { isCardOver, isOfCard, rewritten } from '../domain/added-lines.ts';
import type { Rewritten } from '../domain/added-lines.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { sameBytes, sameWrite, withLineFeeds } from '../domain/steady-write.ts';
import { createOldCopies, hasOldCopy } from './old-copies.ts';
import type { Clock } from './ports/clock.ts';
import type { Files, FilesError } from './ports/files.ts';
import type { Repairs } from './repairs.ts';
import type { UnrecordedNotes } from './unrecorded-notes.ts';
import type { WordGuard } from './word-guard.ts';

// Where a copy of an old note goes that somebody wrote in, and the notes that are looked through for that: those that a repair
// names, and with `unrecorded` those that no record names.
export type KeepOld = {
  readonly clock: Clock;
  readonly kbRoot: string;
  readonly repairs: Repairs;
  readonly unrecorded?: UnrecordedNotes;
  readonly words?: WordGuard;
};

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
const createRepair = (files: Files, { clock, kbRoot, repairs, words }: KeepOld): Write => {
  const copyOf = createOldCopies({ files, clock, kbRoot, repairs });
  const keep = async (path: string, old: string, isWritten: boolean): Promise<Result<void, FilesError>> => {
    const kept = await copyOf(path, old);
    // A run that was stopped between the copy and the write told nobody of a copy that is there.
    if (kept.ok && (kept.value.isNew || isWritten)) repairs.copied(kept.value.copy);
    return kept.ok ? ok(undefined) : kept;
  };
  // With the lines of a person below it, or with a text that was there before, nobody knows whose words a note holds.
  const tell = async (path: string, text: string, { isPure, isCopied }: { readonly isPure: boolean; readonly isCopied: boolean }): Promise<void> => {
    if (isPure) await words?.wrote(path, text);
    else if (isCopied) words?.repaired(path, text);
  };
  // Writes the text, and says that it is safe when a copy has the words, or when there are none. Lines that go below the
  // new text are always in a copy too.
  const put = async (path: string, held: string, content: string, { text, keepsOld: isCopied }: Rewritten): Promise<Result<void, FilesError>> => {
    const isSafe = isCopied || isProof(repairs, path, held, content);
    const isThere = isSame(path, held, text);
    const written = isThere ? ok(undefined) : await files.writeText(path, text);
    if (written.ok && isSafe) repairs.makeSafe(path, isThere ? held : text);
    if (written.ok && !isThere) await tell(path, text, { isPure: text === content, isCopied });
    return written;
  };
  const leftBy = (path: string, held: string, text: string, isWritten: boolean): string => (isWritten && !isSame(path, held, text) ? text : withLineFeeds(held));
  // What a person saved between two writes of this note in one source: the second one starts from the old note, not from it.
  const keepSaved = async (path: string, held: string, last = withLineFeeds(held)): Promise<Result<void, FilesError>> =>
    withLineFeeds(held) === last || repairs.isSafe(path, held) ? ok(undefined) : keep(path, held, true);
  return async (path, held, content) => {
    const { note, isKept, last } = repairs.before(path) ?? { note: held, isKept: false };
    const saved = await keepSaved(path, held, last);
    if (!saved.ok) return saved;
    const old = withLineFeeds(note);
    const { text, keepsOld } = rewritten(old, content, repairs.reasons(), repairs.names());
    if (keepsOld && !isKept) {
      const kept = await keep(path, note, !isSame(path, old, text));
      if (!kept.ok) return kept;
    }
    const isCopied = keepsOld || isKept;
    const written = await put(path, held, content, { text, keepsOld: isCopied });
    if (keepsOld || isCardOver(old, content)) repairs.remember(path, { note, isKept: isCopied, last: leftBy(path, held, text, written.ok) });
    return written;
  };
};

// Put between every sync and the disk. A note is written only when its text changed, not counting
// when it was synced, so it keeps the time of its last real change, and a file kept as bytes only
// when its bytes changed: a run that found nothing new changes no file. Markdown is written with line
// feeds alone, whatever the source sent. With `keepOld`, the notes that a repair names, and those that no
// record names, are looked through first. With `words`, each other note in which somebody can have written is copied first.
//
// Nobody knows what is in a file that the disk did not give, so nothing takes its place in the same run, also when a later
// read works: the sync that looked at it took it for one that says nothing. That write is refused, whatever its reason is,
// and the next run makes it. A state that this run has read or written before is known, so its next save is made: one refused
// look at it does not stop each later save.
export const withSteadyWrites = (files: Files, keepOld?: KeepOld): Files => {
  const unrecorded = keepOld?.unrecorded;
  const repairs = keepOld?.repairs;
  const words = keepOld?.words;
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
    if (written.ok) await words?.wrote(path, text);
    return written;
  };
  const kept: Write = async (path, held, text) => {
    const copied = await words?.keep(path, held);
    return copied?.ok === false ? copied : plain(path, held, text);
  };
  // Safe says that a copy has the words. A prune can have deleted that copy since: then the note is copied like each other one.
  const free: Write = async (path, held, text) => (keepOld !== undefined && (await hasOldCopy({ ...keepOld, files }, path)) ? plain(path, held, text) : kept(path, held, text));
  const isLookedThrough = async (path: string): Promise<boolean> => repairs?.isNamed(path) === true || (await unrecorded?.isUnrecorded(path)) === true;
  const over: Write = async (path, held, text) => {
    if (isSame(path, held, text)) {
      if (isSafeAfter(path, held, text)) repairs?.makeSafe(path, held);
      return ok(undefined);
    }
    if (repair === undefined || repairs === undefined) return plain(path, held, text);
    if (!(await isLookedThrough(path))) return kept(path, held, text);
    return isFree(repairs, path, held) ? free(path, held, text) : repair(path, held, text);
  };
  const put = async (path: string, held: Awaited<ReturnType<Files['readText']>>, text: string): Promise<Result<void, FilesError>> => {
    if (held.ok) return over(path, held.value, text);
    return plain(path, held.error.kind === 'not-found' ? undefined : '', text);
  };
  return {
    ...files,
    readText: async (path) => {
      const read = await look(path);
      if (read.ok) await words?.saw(path, read.value);
      return read;
    },
    peekText: look,
    carry: (to, from) => words?.carry(to, from),
    writeText: async (path, content) => {
      const text = path.endsWith('.md') ? withLineFeeds(content) : content;
      const held = await look(path);
      const refused = unread.get(path);
      const written: Result<void, FilesError> = refused === undefined ? await put(path, held, text) : err({ kind: 'write-failed', path, message: refused });
      words?.ended(path, written);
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
      if (moved.ok) await words?.moved(from, to);
      return moved;
    },
  };
};
