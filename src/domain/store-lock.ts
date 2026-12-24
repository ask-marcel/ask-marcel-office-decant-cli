import { parseJson } from './utilities/parse-json.ts';

// The file that says which ask-marcel-office-sync process writes to a knowledge base now: one process on one store,
// so a prune never deletes a note that a sync writes at the same time.
export const LOCK_FILE = '.sync.lock';

// Which process has an id: its start, and `where` this id counts (`isOtherProcess`).
export type ProcessMark = { readonly process: string; readonly where: string };

// The process, when it took the lock, and the command it runs, which is what a second run names.
// `mark`: the process itself. 0.3.0 writes none, and does not look at it.
export type LockRecord = { readonly pid: number; readonly started: string; readonly command: string; readonly mark?: ProcessMark };

export const lockText = ({ pid, started, command, mark }: LockRecord): string => `${JSON.stringify({ pid, started, command, ...mark })}\n`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isWhole = (value: unknown): value is number => Number.isInteger(value);

// Undefined for a file that is not a lock record, for example one that a crash cut.
export const parseLock = (text: string): LockRecord | undefined => {
  const raw = parseJson(text);
  if (!raw.ok || !isRecord(raw.value)) return undefined;
  const { pid, started, command, process, where } = raw.value;
  if (!isWhole(pid) || typeof started !== 'string' || typeof command !== 'string') return undefined;
  return { pid, started, command, ...(typeof process === 'string' && typeof where === 'string' && { mark: { process, where } }) };
};

// The start of a process, in one of two forms. Linux counts it from the start of the computer, so no
// clock is in it: `boot <id of this start of the computer> <count>`. Windows and macOS keep the time at
// which the process started, and do not change it when the clock changes.
const BOOT = 'boot ';
export const bootMark = (boot: string, count: string): string => `${BOOT}${boot} ${count}`;
const bootOf = (start: string): string => start.slice(0, start.lastIndexOf(' '));

// Where a process id counts: the computer, and on Linux the namespace too, because each container has its
// own process 1. The first namespace of a computer has the same number after each start of it. A container gets a new one.
export const FIRST_NAMESPACE = 'pid:[4026531836]';
export const placeMark = (computer: string, namespace = ''): string => `${computer} ${namespace}`.trim();

// Is the lock from another computer or container? Then no process id here says anything about its run.
export const isElsewhere = (kept: ProcessMark | undefined, here: ProcessMark | undefined): boolean => kept !== undefined && kept.where !== here?.where;

// The program and the system read the same start some milliseconds apart, and the clock can be
// corrected between the two.
export const ALLOWED_MS = 60_000;

// A process id is given again after a restart of the computer, so the process that has it now can be
// another program. True only when the two marks prove that. Any doubt is false: another computer or
// another container that shares the folder has a process with the same id, and the one of the lock can run there.
export const isOtherProcess = (kept: ProcessMark | undefined, now: ProcessMark | undefined): boolean => {
  if (kept === undefined || now === undefined || kept.where !== now.where) return false;
  const [isKeptCount, isCount] = [kept.process.startsWith(BOOT), now.process.startsWith(BOOT)];
  if (isKeptCount && isCount) return kept.process !== now.process && (bootOf(kept.process) === bootOf(now.process) || now.where.endsWith(FIRST_NAMESPACE));
  // One of each form tells nothing. It must not be read as a time: a date parser can find a year in the count.
  if (isKeptCount || isCount) return false;
  // A text that is no time gives no number, and no number is later than another one.
  return Date.parse(now.process) > Date.parse(kept.process) + ALLOWED_MS;
};

// Who has the right to take a lock over: the process id, and the place where it counts.
export const ownerText = (pid: number, where: string): string => `${pid} ${where}`;
export const isOwnerGone = (text: string, where: string, alive: (pid: number) => boolean): boolean => {
  const [id, ...place] = text.split(' ');
  return place.join(' ') === where && Number.isInteger(Number(id)) && !alive(Number(id));
};

// A run moves the time of its lock each `MOVE_MS`, and a run that waits looks each `LOOK_MS`. So a lock whose time stands
// still for `LOOKS` looks has no run. The three belong together: the wait has to be many moves long, or a slow run loses its lock.
export const MOVE_MS = 15_000;
export const LOOK_MS = 5000;
export const LOOKS = 60;

export const watchingMessage = (kbRoot: string): string => `Another computer or container left ${kbRoot}/${LOCK_FILE}. Looking for up to 5 minutes if it still runs...`;

export const lostMessage = (kbRoot: string): string =>
  `This run stopped, because another run took over ${kbRoot} while this computer slept or did not answer. All that it saved stays. Run again later.`;

export const heldMessage = (kbRoot: string, held: LockRecord, file: string = LOCK_FILE): string =>
  `${kbRoot} is in use by ask-marcel-office-sync process ${held.pid} (${held.command}, started ${held.started}). Wait for it to end, then run again. When the computer was restarted since then and this message stays, delete ${kbRoot}/${file}.`;
