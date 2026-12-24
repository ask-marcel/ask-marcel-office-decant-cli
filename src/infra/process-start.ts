import { bootMark } from '../domain/store-lock.ts';
import type { ProcessStart } from '../use-cases/ports/lock-file.ts';

// Runs a program of the system and gives what it prints, or undefined when it cannot run, fails or takes too long.
export type AskSystem = (command: ReadonlyArray<string>) => Promise<string | undefined>;

const DEADLINE_MS = 10_000;

// `ps` prints the time in the zone and the language of its environment.
export const askSystem: AskSystem = async (command) => {
  try {
    const env = { ...process.env, LC_ALL: 'C', TZ: 'UTC' };
    const child = Bun.spawn([...command], { env, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: DEADLINE_MS, windowsHide: true });
    const text = await new Response(child.stdout).text();
    return (await child.exited) === 0 ? text.trim() : undefined;
  } catch {
    return undefined;
  }
};

const isoOf = (ms: number): string | undefined => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined);

// The start time is field 22. The name of the program is field 2, in brackets, and can hold spaces and brackets.
const FIELDS_AFTER_NAME = 19;

const onLinux = async (id: string): Promise<string | undefined> => {
  try {
    const [stat, boot] = await Promise.all([Bun.file(`/proc/${id}/stat`).text(), Bun.file('/proc/sys/kernel/random/boot_id').text()]);
    const count = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[FIELDS_AFTER_NAME];
    return count === undefined ? undefined : bootMark(boot.trim(), count);
  } catch {
    return undefined;
  }
};

// Windows counts from the year 1601, in steps of 100 nanoseconds.
const STEPS_IN_MS = 10_000;
const FROM_1601_MS = 11_644_473_600_000;

const onWindows = async (ask: AskSystem, pid: number): Promise<string | undefined> => {
  const script = `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToFileTimeUtc()`;
  const steps = await ask(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script]);
  return isoOf(Number(steps) / STEPS_IN_MS - FROM_1601_MS);
};

const withPs = async (ask: AskSystem, pid: number): Promise<string | undefined> => isoOf(Date.parse(`${await ask(['ps', '-o', 'lstart=', '-p', String(pid)])} UTC`));

// Linux gives both starts from a file. On Windows and macOS this program knows its own start, and only
// the start of another process needs a program of the system: a run that finds a lock with a living
// process id asks for it, and no other run does.
export const createProcessStart = (platform: string = process.platform, ask: AskSystem = askSystem): ProcessStart => ({
  own: async () => (platform === 'linux' ? onLinux('self') : isoOf(performance.timeOrigin)),
  of: async (pid) => {
    if (platform === 'linux') return onLinux(String(pid));
    return platform === 'win32' ? onWindows(ask, pid) : withPs(ask, pid);
  },
});
