import { WINDOWS_PATH_LIMIT } from '../domain/kb-path.ts';

export type Config = {
  readonly logLevel: string;
  readonly kbRoot: string;
  // How long a path may be as ask-marcel-office-sync writes it: what Windows accepts, less the folders in front of
  // the knowledge base on disk. Absent when the run was given no way to resolve the folder.
  readonly pathBudget?: number;
  // Why the knowledge base folder is refused: on Windows, a folder too long for the paths ask-marcel-office-sync
  // writes below it. Absent when the folder is accepted.
  readonly rootRefusal?: string;
  // If a person is at the computer: only then can a lapsed sign-in open a browser.
  readonly interactive: boolean;
  readonly timezone: string;
  // What to say of a zone in the settings that this computer does not know. Absent when there is none.
  readonly zoneWarning?: string;
  // How long one file may take to convert before it is stopped.
  readonly convertTimeoutSeconds: number;
  // How long the library lets one download take, when the environment names it.
  readonly downloadTimeoutMs?: number;
};

export type ConfigInput = {
  readonly env: Readonly<Record<string, string | undefined>>;
  // What `--out` named for this run. It wins over `KB_ROOT`, which is kept for every run.
  readonly out?: string;
  // `process.platform`, given rather than read here, so a test can say it runs on Windows.
  readonly platform?: string;
  // Turns the knowledge base folder into the absolute path it is on disk. Given rather than called
  // here, since the answer depends on the folder the run was started in.
  readonly resolvePath?: (path: string) => string;
  // An `ask-marcel-office-sync get`: it writes one note, and a write that Windows refuses says the path and its
  // length, so its folder is not refused at the start.
  readonly getsOne?: boolean;
  readonly interactive: boolean;
  // What `--timezone` asked for, empty when it asked for nothing, the zone the knowledge base keeps,
  // and the zone this machine keeps. They arrive as parameters so nothing here reads the clock, the
  // environment or the disk for itself.
  readonly timezone: string;
  readonly storedTimezone?: string;
  readonly machineTimezone: string;
  readonly convertTimeoutSeconds?: number;
};

// How long one file may take to convert when the run named no limit: long enough for a workbook of
// a few hundred thousand cells, short enough that a stalled one costs minutes of a run and not hours.
const CONVERT_TIMEOUT_SECONDS = 120;

// Every path under the knowledge base is joined with `/`. Windows accepts that separator, so a
// folder named there with `\` is spelled with `/` too, and no path holds both. Elsewhere a backslash
// is an ordinary character in a name, and is kept.
// One folder also has one name: `./kb` and `kb/` are `kb`, as the states record the paths under it.
const withoutTail = (named: string): string => {
  let end = named.length;
  while (end > 1 && named[end - 1] === '/') end -= 1;
  return named.slice(0, end);
};

const kbRootFor = (named: string, platform: string | undefined): string => {
  const slashed = withoutTail(platform === 'win32' ? named.replaceAll('\\', '/') : named);
  const trimmed = slashed.replace(/^(?:\.\/)+/, '');
  return trimmed.length === 0 ? slashed : trimmed;
};

// Windows counts a path from the drive letter, so the folders in front of the knowledge base come
// off its limit before any name inside it is planned.
const pathBudgetFor = (kbRoot: string, resolvePath: ((path: string) => string) | undefined): number | undefined =>
  resolvePath === undefined ? undefined : WINDOWS_PATH_LIMIT - (resolvePath(kbRoot).length - kbRoot.length);

// The deepest path ask-marcel-office-sync makes from its own names, below the knowledge base folder: the note of a
// mail thread with the file a write puts beside it. `/Mailbox/threads/` (17), the thread folder (a
// day of 10, an id of 10, a name of 40 and two dashes: 62), `/` (1), the note (a name of 60 and
// `.md`: 63), and the 8 characters of the write. Names that come from the source (a plan, a bucket,
// a folder of a site) have no such limit, and a path below them can still go past what Windows takes.
const ROOM_BELOW_ROOT = 151;

// A folder that leaves less room fails a part of every mailbox sync on Windows, so a sync is refused
// before anything is read. Elsewhere the limit does not apply.
const rootRefusalFor = (kbRoot: string, input: ConfigInput): string | undefined => {
  if (input.getsOne === true || input.platform !== 'win32' || input.resolvePath === undefined) return undefined;
  const folder = input.resolvePath(kbRoot);
  const most = WINDOWS_PATH_LIMIT - ROOM_BELOW_ROOT;
  return folder.length <= most
    ? undefined
    : `the folder ${folder} has ${folder.length} characters, and ask-marcel-office-sync needs ${ROOM_BELOW_ROOT} below it: use a folder of at most ${most} characters`;
};

// The only module that reads the environment: every other layer takes its values as parameters, so
// nothing downstream depends on process.env, and the composition root stays testable.
export const readConfig = (input: ConfigInput): Config => {
  const kbRoot = kbRootFor(input.out ?? input.env['KB_ROOT'] ?? 'kb', input.platform);
  return {
    logLevel: input.env['KB_LOG_LEVEL'] ?? 'error',
    kbRoot,
    pathBudget: pathBudgetFor(kbRoot, input.resolvePath),
    rootRefusal: rootRefusalFor(kbRoot, input),
    interactive: input.interactive,
    timezone: input.timezone === '' ? (input.storedTimezone ?? input.machineTimezone) : input.timezone,
    convertTimeoutSeconds: input.convertTimeoutSeconds ?? CONVERT_TIMEOUT_SECONDS,
    downloadTimeoutMs: Number(input.env['ASKMARCEL_BINARY_TIMEOUT_MS'] ?? 0) || undefined,
  };
};
