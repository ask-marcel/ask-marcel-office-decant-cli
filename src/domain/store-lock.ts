import { parseJson } from './utilities/parse-json.ts';

// The file that says which ask-marcel-office-sync process writes to a knowledge base now: one process on one store,
// so a prune never deletes a note that a sync writes at the same time.
export const LOCK_FILE = '.sync.lock';

// The process, when it took the lock, and the command it runs, which is what a second run names.
// `process`: the start of the process itself (see `isOtherProcess`). 0.3.0 writes none, and does not
// look at it.
export type LockRecord = { readonly pid: number; readonly started: string; readonly command: string; readonly process?: string };

export const lockText = (record: LockRecord): string => `${JSON.stringify({ pid: record.pid, started: record.started, command: record.command, process: record.process })}\n`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isWhole = (value: unknown): value is number => Number.isInteger(value);

// Undefined for a file that is not a lock record, for example one that a crash cut.
export const parseLock = (text: string): LockRecord | undefined => {
  const raw = parseJson(text);
  if (!raw.ok || !isRecord(raw.value)) return undefined;
  const { pid, started, command, process } = raw.value;
  if (!isWhole(pid) || typeof started !== 'string' || typeof command !== 'string') return undefined;
  return { pid, started, command, ...(typeof process === 'string' && { process }) };
};

// The start of a process, in one of two forms. Linux counts it from the start of the computer, so no
// clock is in it: `boot <id of this start of the computer> <count>`. Windows and macOS keep the time at
// which the process started, and do not change it when the clock changes.
const BOOT = 'boot ';
export const bootMark = (boot: string, count: string): string => `${BOOT}${boot} ${count}`;

// The program and the system read the same start some milliseconds apart, and the clock can be
// corrected between the two.
const ALLOWED_MS = 60_000;

// A process id is given again after a restart of the computer, so the process that has it now can be
// another program. True only when the two starts prove that. Any doubt is false.
export const isOtherProcess = (kept: string | undefined, now: string | undefined): boolean => {
  if (kept === undefined || now === undefined) return false;
  const [isKeptCount, isCount] = [kept.startsWith(BOOT), now.startsWith(BOOT)];
  // One of each form tells nothing. It must not be read as a time: a date parser can find a year in the count.
  if (isKeptCount || isCount) return isKeptCount && isCount && kept !== now;
  // A text that is no time gives no number, and no number is later than another one.
  return Date.parse(now) > Date.parse(kept) + ALLOWED_MS;
};

export const heldMessage = (kbRoot: string, held: LockRecord, file: string = LOCK_FILE): string =>
  `${kbRoot} is in use by ask-marcel-office-sync process ${held.pid} (${held.command}, started ${held.started}). Wait for it to end, then run again. When the computer was restarted since then and this message stays, delete ${kbRoot}/${file}.`;
