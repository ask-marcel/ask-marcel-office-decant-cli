// The number of a process namespace is the target of a link, which the Bun file API does not read: the boundary carve-out of
// rule 20, as in `files-bun.ts`.
import { readlink } from 'node:fs/promises';
import { hostname } from 'node:os';
import { ALLOWED_MS, bootMark, placeMark } from '../domain/store-lock.ts';
import type { ProcessMark } from '../domain/store-lock.ts';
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

// The name of a computer is private, and people copy a knowledge base: the lock holds only a short digest of it.
const digestOf = (text: string): string => new Bun.CryptoHasher('sha256').update(text).digest('hex').slice(0, 16);

// The start time is field 22. The name of the program is field 2, in brackets, and can hold spaces and brackets.
const FIELDS_AFTER_NAME = 19;

const MACHINE_FILE = '/etc/machine-id';

// Many containers have no id of their computer, or an empty one. The id of the start of the computer stands for it: two
// containers with the same start and the same namespace are one.
type Computer = { readonly machineFile: string; readonly name: string };
const computerOf = async ({ machineFile, name }: Computer, boot: string): Promise<string> => {
  const file = Bun.file(machineFile);
  const machine = (await file.exists()) ? (await file.text()).trim() : '';
  return digestOf(machine === '' ? boot : `${machine} ${name}`);
};

const onLinux = async (id: string, computer: Computer): Promise<ProcessMark | undefined> => {
  try {
    const files = [`/proc/${id}/stat`, '/proc/sys/kernel/random/boot_id'].map(async (path) => Bun.file(path).text());
    const [stat = '', boot = ''] = await Promise.all(files);
    const namespace = await readlink('/proc/self/ns/pid');
    const count = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[FIELDS_AFTER_NAME];
    return count === undefined ? undefined : { process: bootMark(boot.trim(), count), where: placeMark(await computerOf(computer, boot.trim()), namespace) };
  } catch {
    return undefined;
  }
};

// Windows counts from the year 1601, in steps of 100 nanoseconds.
const STEPS_IN_MS = 10_000;
const FROM_1601_MS = 11_644_473_600_000;

// One line for each process: its id, a space and its start.
type Asked = { readonly command: (ids: ReadonlyArray<number>) => ReadonlyArray<string>; readonly timeOf: (text: string) => number };
const WINDOWS: Asked = {
  command: (ids) => [
    'powershell.exe',
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `Get-Process -Id ${ids.join(',')} -ErrorAction Stop | ForEach-Object { $_.Id.ToString() + ' ' + $_.StartTime.ToFileTimeUtc() }`,
  ],
  timeOf: (text) => Number(text) / STEPS_IN_MS - FROM_1601_MS,
};
const PS: Asked = { command: (ids) => ['ps', '-o', 'pid=,lstart=', '-p', ids.join(',')], timeOf: (text) => Date.parse(`${text} UTC`) };

const startsIn = (text: string, timeOf: Asked['timeOf']): ReadonlyMap<number, number> =>
  new Map(
    text.split('\n').map((line) => {
      const [id, ...start] = line.trim().split(/\s+/);
      return [Number(id), timeOf(start.join(' '))];
    })
  );

const ownMark = (time: number): ProcessMark => ({ process: new Date(time).toISOString(), where: placeMark(digestOf(hostname())) });

// The same answer gives the start of this process, which it knows. An answer that is wrong about it (another zone, another
// form, another unit) tells nothing of the other process, and neither does a start that is still to come.
const askedStart = async (ask: AskSystem, { command, timeOf }: Asked, pid: number): Promise<ProcessMark | undefined> => {
  const starts = startsIn((await ask(command([...new Set([pid, process.pid])]))) ?? '', timeOf);
  const [own = Number.NaN, other = Number.NaN] = [starts.get(process.pid), starts.get(pid)];
  const isTrue = Math.abs(own - performance.timeOrigin) <= ALLOWED_MS && other > 0 && other <= Date.now();
  return isTrue ? ownMark(other) : undefined;
};

// Linux gives both starts from a file. On Windows and macOS this program knows its own start, and only
// the start of another process needs a program of the system: a run that finds a lock with a living
// process id asks for it, and no other run does.
export const createProcessStart = (
  platform: string = process.platform,
  ask: AskSystem = askSystem,
  machineFile: string = MACHINE_FILE,
  name: string = hostname()
): ProcessStart => ({
  own: async () => (platform === 'linux' ? onLinux('self', { machineFile, name }) : ownMark(performance.timeOrigin)),
  of: async (pid) => {
    if (platform === 'linux') return onLinux(String(pid), { machineFile, name });
    return askedStart(ask, platform === 'win32' ? WINDOWS : PS, pid);
  },
});
