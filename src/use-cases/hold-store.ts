import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { LOCK_FILE, LOOKS, heldMessage, isElsewhere, isOtherProcess, lockText, parseLock, watchingMessage } from '../domain/store-lock.ts';
import type { LockRecord } from '../domain/store-lock.ts';
import type { LockGuard } from './lock-guard.ts';
import type { Clock } from './ports/clock.ts';
import type { LockBeat, LockFile, ProcessAlive, ProcessStart } from './ports/lock-file.ts';

// With no `start`, a lock holds while any process has its process id. With no `beat`, a lock from another place is
// judged like one from here. `guard`: sees when another run took the lock of this one over. `show`: tells a person why the run waits, and '' takes the text away.
export type HoldStoreDeps = {
  readonly lock: LockFile;
  readonly alive: ProcessAlive;
  readonly start?: ProcessStart;
  readonly beat?: LockBeat;
  readonly guard?: LockGuard;
  readonly show?: (text: string) => void;
  readonly pid: number;
  readonly clock: Clock;
  readonly kbRoot: string;
};

// Another live process holds the store, or the lock file cannot be made at all.
export type StoreRefused = { readonly kind: 'held' | 'lock-failed'; readonly message: string };

// Runs the work of one command while this process holds the store, and lets the store go after it.
export type HoldStore = <T>(command: string, work: () => Promise<T>) => Promise<Result<T, StoreRefused>>;

type Taking = Result<void, StoreRefused>;

const refusedBy = (deps: HoldStoreDeps, held: LockRecord): Taking => err({ kind: 'held', message: heldMessage(deps.kbRoot, held) });

// Asked only when a process has the id, since the answer can take a second on Windows.
const isGone = async (deps: HoldStoreDeps, held: LockRecord): Promise<boolean> => {
  if (!deps.alive(held.pid)) return true;
  return held.mark !== undefined && isOtherProcess(held.mark, await deps.start?.of(held.pid));
};

// The looks are counted, and no clock is read: a computer that sleeps counts none.
// `changed`: the file is not the same one any more, so its run ended or another one took it over.
type Life = 'lives' | 'silent' | 'changed';
const lifeOf = async (deps: HoldStoreDeps, beat: LockBeat, text: string): Promise<Life> => {
  const first = await beat.look();
  for (let look = 0; look < LOOKS; look += 1) {
    await beat.pause();
    const now = await deps.lock.read();
    if (!now.ok || now.value !== text) return 'changed';
    // A time that cannot be read proves nothing.
    if (first === undefined || (await beat.look()) !== first) return 'lives';
  }
  return 'silent';
};

const watch = async (deps: HoldStoreDeps, beat: LockBeat, text: string): Promise<Life> => {
  deps.show?.(watchingMessage(deps.kbRoot));
  const life = await lifeOf(deps, beat, text);
  deps.show?.('');
  return life;
};

// The text of the file, and its record when its run still works. A file that is not a record, or one
// whose run is gone, holds nothing. No text: there is no file now, which is not the same as a file with an empty text. Another
// run can be making its lock at this moment, so there is nothing to delete.
type Found = { readonly text?: string; readonly holder?: LockRecord };
const readHolder = async (deps: HoldStoreDeps, own: LockRecord): Promise<Found> => {
  const read = await deps.lock.read();
  if (!read.ok && read.error.kind === 'not-found') return {};
  const text = read.ok ? read.value : '';
  const held = parseLock(text);
  if (held === undefined) return { text };
  if (deps.beat === undefined || !isElsewhere(held.mark, own.mark)) return (await isGone(deps, held)) ? { text } : { text, holder: held };
  const life = await watch(deps, deps.beat, text);
  if (life === 'changed') return readHolder(deps, own);
  return life === 'silent' ? { text } : { text, holder: held };
};

const create = async (deps: HoldStoreDeps, record: LockRecord): Promise<Result<boolean, StoreRefused>> => {
  const made = await deps.lock.create(lockText(record));
  if (!made.ok) return err({ kind: 'lock-failed', message: `ask-marcel-office-sync cannot make ${deps.kbRoot}/${LOCK_FILE}: ${made.error.message}` });
  return ok(made.value === 'created');
};

// A lock that holds nothing is taken over: deleted, then made again, one time. Of two processes that
// both take over, one deletes the text that it read, and the other one finds the new record.
// `failure`: why this run could not delete the old lock, after it tried.
type Tried = { readonly failure?: string };
const take = async (deps: HoldStoreDeps, record: LockRecord, tried?: Tried): Promise<Taking> => {
  const made = await create(deps, record);
  if (!made.ok) return made;
  if (made.value) return ok(undefined);
  const { text, holder } = await readHolder(deps, record);
  if (holder !== undefined) return refusedBy(deps, holder);
  if (tried !== undefined) return err({ kind: 'held', message: tried.failure ?? `another process made ${deps.kbRoot}/${LOCK_FILE} at the same moment` });
  if (text === undefined) return take(deps, record, {});
  const removed = await deps.lock.remove(text, record.mark?.where);
  return take(deps, record, removed.ok ? {} : { failure: `ask-marcel-office-sync cannot take over ${deps.kbRoot}/${LOCK_FILE}: ${removed.error.message}` });
};

// Only the lock that this process wrote goes. A process id is not enough: in another container, another run can have the same one.
const release = async (deps: HoldStoreDeps, record: LockRecord): Promise<void> => {
  const text = await deps.lock.read();
  if (text.ok && text.value === lockText(record)) await deps.lock.remove();
};

export const createHoldStore =
  (deps: HoldStoreDeps): HoldStore =>
  async (command, work) => {
    const mark = await deps.start?.own();
    const record: LockRecord = { pid: deps.pid, started: deps.clock.nowIso(), command, ...(mark !== undefined && { mark }) };
    const taken = await take(deps, record);
    if (!taken.ok) return taken;
    deps.guard?.keep(lockText(record));
    const stop = deps.beat?.start(deps.guard?.look);
    const done = await work();
    await stop?.();
    deps.guard?.free();
    await release(deps, record);
    return ok(done);
  };
