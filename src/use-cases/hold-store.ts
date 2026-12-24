import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { LOCK_FILE, heldMessage, isOtherProcess, lockText, parseLock } from '../domain/store-lock.ts';
import type { LockRecord } from '../domain/store-lock.ts';
import type { Clock } from './ports/clock.ts';
import type { LockFile, ProcessAlive, ProcessStart } from './ports/lock-file.ts';

// With no `start`, a lock holds while any process has its process id.
export type HoldStoreDeps = {
  readonly lock: LockFile;
  readonly alive: ProcessAlive;
  readonly start?: ProcessStart;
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

// The text of the file, and its record when it names a process that runs now. A file that is not a
// record, or one that names a process that is gone, holds nothing.
const readHolder = async (deps: HoldStoreDeps): Promise<{ readonly text: string; readonly holder?: LockRecord }> => {
  const read = await deps.lock.read();
  const text = read.ok ? read.value : '';
  const held = parseLock(text);
  return held === undefined || (await isGone(deps, held)) ? { text } : { text, holder: held };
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
  const { text, holder } = await readHolder(deps);
  if (holder !== undefined) return refusedBy(deps, holder);
  if (tried !== undefined) return err({ kind: 'held', message: tried.failure ?? `another process made ${deps.kbRoot}/${LOCK_FILE} at the same moment` });
  const removed = await deps.lock.remove(text);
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
    const done = await work();
    await release(deps, record);
    return ok(done);
  };
