import { parseJson } from './utilities/parse-json.ts';

// The file that says which ask-marcel-office-sync process writes to a knowledge base now: one process on one store,
// so a prune never deletes a note that a sync writes at the same time.
export const LOCK_FILE = '.sync.lock';

// The process, when it started, and the command it runs, which is what a second run names.
export type LockRecord = { readonly pid: number; readonly started: string; readonly command: string };

export const lockText = (record: LockRecord): string => `${JSON.stringify({ pid: record.pid, started: record.started, command: record.command })}\n`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isWhole = (value: unknown): value is number => Number.isInteger(value);

// Undefined for a file that is not a lock record, for example one that a crash cut.
export const parseLock = (text: string): LockRecord | undefined => {
  const raw = parseJson(text);
  if (!raw.ok || !isRecord(raw.value)) return undefined;
  const { pid, started, command } = raw.value;
  return isWhole(pid) && typeof started === 'string' && typeof command === 'string' ? { pid, started, command } : undefined;
};

export const heldMessage = (kbRoot: string, held: LockRecord, file: string = LOCK_FILE): string =>
  `${kbRoot} is in use by ask-marcel-office-sync process ${held.pid} (${held.command}, started ${held.started}). Wait for it to end. If that process is gone, delete ${kbRoot}/${file}.`;
