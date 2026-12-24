import type { Result } from '../domain/result.ts';
import { isKnownZone } from '../domain/zoned-day.ts';
import { SINCE_DAYS_SHAPE, SINCE_SHAPE, parseSince, parseSinceDays } from '../domain/sync-window.ts';
import { parseGetTarget } from '../domain/get-target.ts';
import type { GetTarget } from '../domain/get-target.ts';
import { err, ok } from '../domain/result.ts';
import { DEFAULT_KEEP_RUNS_DAYS } from '../domain/change-row.ts';
import type { WholeKind } from '../use-cases/run-sync.ts';
import { SOURCE_KINDS_SHAPE, parseSourceKinds } from '../domain/update-scope.ts';
import type { UpdateScope } from '../domain/update-scope.ts';
import { PRUNE_DAYS_SHAPE, PRUNE_KINDS_SHAPE, parsePruneDays, parsePruneKinds } from '../domain/prune-settings.ts';
import type { PruneKind } from '../domain/prune-settings.ts';
import { givenTwice, holdsOnePlace } from './given-twice.ts';

export type Command = 'sync' | 'update' | 'get' | 'prune';

export type Options = {
  readonly command: Command;
  // The one thing `get` was asked for: a file by its address, or a mail by its id or its address.
  readonly target?: GetTarget;
  readonly siteId?: string;
  readonly siteUrl?: string;
  readonly groupId?: string;
  readonly todoListId?: string;
  readonly teamId?: string;
  readonly notebookId?: string;
  readonly listsSite?: string;
  readonly planId?: string;
  readonly driveIds: ReadonlyArray<string>;
  readonly dryRun: boolean;
  readonly maxSizeMb: number;
  readonly refresh: boolean;
  readonly concurrency: number;
  // How long one file may take to convert before it is stopped. None means the composition decides.
  readonly convertTimeoutSeconds?: number;
  readonly assumeYes: boolean;
  readonly mailbox: boolean;
  readonly people: boolean;
  readonly calendar: boolean;
  readonly onedrive: boolean;
  // Follow every Teams chat.
  readonly chats: boolean;
  // Follow one more Teams chat, by its topic, by somebody in it, or by its id.
  readonly chat?: string;
  // The kinds of source taken whole, every one of each, in the order the flags came.
  readonly every: ReadonlyArray<WholeKind>;
  // Asked for the usage and nothing else. A flag rather than a command, because it can be asked
  // beside real work and has to win there: printing the usage and doing nothing is the safe reading
  // of `ask-marcel-office-sync --mailbox --help`, where the alternative is a sync nobody meant to start.
  readonly help: boolean;
  // Asked for its version, as a person does who reports a problem: printed, and nothing else is done.
  readonly version?: boolean;
  readonly since?: string;
  // How many days back from today the run reaches, kept as a count so the window moves each day.
  readonly sinceDays?: number;
  // The kinds of source an update takes, and the ones it leaves out. Absent: every kind.
  readonly scope?: UpdateScope;
  // An update that finished less than this many minutes ago makes this one do nothing.
  readonly maxAgeMinutes?: number;
  // How many days of `_runs/` folders, the change files, to keep.
  readonly keepRunsDays: number;
  // The folder the knowledge base is written to. None means the configuration decides, which reads
  // `KB_ROOT` and falls back to `kb`.
  readonly out?: string;
  // Empty means the zone the knowledge base keeps, else the machine's own, resolved where the run is
  // composed rather than here: a default read at module load would be a runtime value frozen into a
  // constant.
  readonly timezone: string;
  // `prune --older-than`: the age in days past which a unit is deleted, for this prune only.
  readonly olderThan?: number;
  // `--prune-older-than` on a sync: the number of days to keep for every later sync, or off to remove it.
  readonly pruneOlderThan?: number | 'off';
  // The kinds of source a prune leaves out, and the mail folders whose threads stay. Absent: none.
  readonly pruneSkip?: ReadonlyArray<PruneKind>;
  readonly pruneKeepFolders?: ReadonlyArray<string>;
  // A file with one unit to keep on each line, read at each prune of this run.
  readonly pruneKeepList?: string;
};

export type OptionsError = { readonly kind: 'bad-option'; readonly message: string };

const DEFAULTS: Options = {
  command: 'sync',
  driveIds: [],
  dryRun: false,
  maxSizeMb: 50,
  refresh: false,
  concurrency: 4,
  assumeYes: false,
  mailbox: false,
  people: false,
  calendar: false,
  onedrive: false,
  chats: false,
  every: [],
  help: false,
  timezone: '',
  keepRunsDays: DEFAULT_KEEP_RUNS_DAYS,
};

// The flags that take a whole kind of source, and the kind each takes. Each takes `all` and nothing
// else for now: a value leaves room for names later, where a bare flag would not.
const WHOLE_FLAGS: ReadonlyMap<string, WholeKind> = new Map<string, WholeKind>([
  ['--sites', 'site'],
  ['--loop', 'loop'],
  ['--teams', 'team'],
  ['--groups', 'group'],
  ['--todo-lists', 'todo'],
  ['--notebooks', 'notebook'],
  ['--plans', 'plan'],
]);

const FLAGS_WITH_VALUE = new Set([
  '--site-id',
  '--site-url',
  '--group-id',
  '--todo-list',
  '--team',
  '--notebook',
  '--lists',
  '--plan',
  '--chat',
  '--chats',
  ...WHOLE_FLAGS.keys(),
  '--drive-id',
  '--max-size-mb',
  '--concurrency',
  '--convert-timeout',
  '--since',
  '--since-days',
  '--max-age',
  '--only',
  '--skip',
  '--keep-runs',
  '--timezone',
  '--out',
  '--older-than',
  '--prune-older-than',
  '--prune-skip',
  '--prune-keep-folder',
  '--prune-keep-list',
]);

// Refused here rather than at the first message. A tenant reports its
// zone in Windows spelling ("China Standard Time") unless it is set to IANA, and that spelling
// names no zone: a run that took it would file every thread under a day counted in UTC.
const withTimezone = (options: Options, value: string): Result<Options, OptionsError> =>
  isKnownZone(value) ? ok({ ...options, timezone: value }) : err({ kind: 'bad-option', message: `--timezone expects an IANA zone such as Asia/Shanghai, got: ${value}` });

const withSize = (options: Options, value: string): Result<Options, OptionsError> => {
  const size = Number(value);
  if (!Number.isFinite(size) || size <= 0) return err({ kind: 'bad-option', message: `--max-size-mb expects a positive number, got: ${value}` });
  return ok({ ...options, maxSizeMb: size });
};

// A whole number of items in flight at once. One means the old strictly-sequential behaviour.
const withConcurrency = (options: Options, value: string): Result<Options, OptionsError> => {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1) return err({ kind: 'bad-option', message: `--concurrency expects a whole number of at least 1, got: ${value}` });
  return ok({ ...options, concurrency: count });
};

const withMaxAge = (options: Options, value: string): Result<Options, OptionsError> => {
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 1) return err({ kind: 'bad-option', message: `--max-age expects a whole number of minutes, at least 1, got: ${value}` });
  return ok({ ...options, maxAgeMinutes: minutes });
};

const withKeepRuns = (options: Options, value: string): Result<Options, OptionsError> => {
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1) return err({ kind: 'bad-option', message: `--keep-runs expects a whole number of days, at least 1, got: ${value}` });
  return ok({ ...options, keepRunsDays: days });
};

const withConvertTimeout = (options: Options, value: string): Result<Options, OptionsError> => {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return err({ kind: 'bad-option', message: `--convert-timeout expects a positive number of seconds, got: ${value}` });
  return ok({ ...options, convertTimeoutSeconds: seconds });
};

// A day, not a moment, or all: what the run reaches back to, kept for every run after it.
const withSince = (options: Options, value: string): Result<Options, OptionsError> => {
  const since = parseSince(value);
  return since.ok ? ok({ ...options, since: since.value }) : err({ kind: 'bad-option', message: `--since expects ${SINCE_SHAPE}, got: ${value}` });
};

const withSinceDays = (options: Options, value: string): Result<Options, OptionsError> => {
  const days = parseSinceDays(value);
  return days.ok ? ok({ ...options, sinceDays: days.value }) : err({ kind: 'bad-option', message: `--since-days expects ${SINCE_DAYS_SHAPE}, got: ${value}` });
};

// `all` takes the lists of every site; anything else names one site. A site called all is still
// named by its id or its address.
const withLists = (options: Options, value: string): Result<Options, OptionsError> => {
  if (value !== 'all') return ok({ ...options, listsSite: value });
  return ok({ ...options, every: options.every.includes('lists') ? options.every : [...options.every, 'lists'] });
};

// A slash on the end names the same folder and is dropped, since every path below is joined with
// one. A name that is only slashes is refused: it is the root of the disk, never a knowledge base.
const withoutEndSlash = (text: string): string => (text.endsWith('/') ? withoutEndSlash(text.slice(0, -1)) : text);

const withOut = (options: Options, value: string): Result<Options, OptionsError> => {
  const out = withoutEndSlash(value);
  return out === '' ? err({ kind: 'bad-option', message: `--out expects a folder, got: ${value}` }) : ok({ ...options, out });
};

type ValueFlag = (options: Options, value: string) => Result<Options, OptionsError>;

const withOlderThan: ValueFlag = (options, value) => {
  const days = parsePruneDays(value);
  return days.ok ? ok({ ...options, olderThan: days.value }) : err({ kind: 'bad-option', message: `--older-than expects ${PRUNE_DAYS_SHAPE}, got: ${value}` });
};

const withPruneOlderThan: ValueFlag = (options, value) => {
  if (value === 'off') return ok({ ...options, pruneOlderThan: 'off' });
  const days = parsePruneDays(value);
  return days.ok ? ok({ ...options, pruneOlderThan: days.value }) : err({ kind: 'bad-option', message: `--prune-older-than expects ${PRUNE_DAYS_SHAPE}, or off, got: ${value}` });
};

// A kind named twice, in one value or in two, is left out once.
const withPruneSkip: ValueFlag = (options, value) => {
  const kinds = parsePruneKinds(value);
  if (!kinds.ok) return err({ kind: 'bad-option', message: `--prune-skip expects ${PRUNE_KINDS_SHAPE}, got: ${value}` });
  return ok({ ...options, pruneSkip: [...new Set([...(options.pruneSkip ?? []), ...kinds.value])] });
};

// `--only` and `--skip`: a kind named twice, in one value or in two, counts once.
const withKinds = (part: keyof UpdateScope): [string, ValueFlag] => [
  `--${part}`,
  (options, value) => {
    const kinds = parseSourceKinds(value);
    if (!kinds.ok) return err({ kind: 'bad-option', message: `--${part} expects ${SOURCE_KINDS_SHAPE}, got: ${value}` });
    return ok({ ...options, scope: { ...options.scope, [part]: [...new Set([...(options.scope?.[part] ?? []), ...kinds.value])] } });
  },
];

// The chats are one source, so `all` here follows every chat of it and lists no kind of source.
const withChats: ValueFlag = (options, value) => (value === 'all' ? ok({ ...options, chats: true }) : err({ kind: 'bad-option', message: `--chats expects all, got: ${value}` }));

// A kind asked for twice is taken once.
const withWhole = (flag: string, kind: WholeKind): [string, ValueFlag] => [
  flag,
  (options, value) => {
    if (value !== 'all') return err({ kind: 'bad-option', message: `${flag} expects all, got: ${value}` });
    return ok({ ...options, every: options.every.includes(kind) ? options.every : [...options.every, kind] });
  },
];

// What each flag that takes a value does with it, one row a flag. `--max-size-mb` is the one left
// out: a flag that takes a value and has no row here takes a size.
const VALUE_FLAGS: ReadonlyMap<string, ValueFlag> = new Map<string, ValueFlag>([
  ['--site-id', (options, value) => ok({ ...options, siteId: value })],
  ['--site-url', (options, value) => ok({ ...options, siteUrl: value })],
  ['--group-id', (options, value) => ok({ ...options, groupId: value })],
  ['--todo-list', (options, value) => ok({ ...options, todoListId: value })],
  ['--team', (options, value) => ok({ ...options, teamId: value })],
  ['--notebook', (options, value) => ok({ ...options, notebookId: value })],
  ['--lists', withLists],
  ['--plan', (options, value) => ok({ ...options, planId: value })],
  ['--chat', (options, value) => ok({ ...options, chat: value })],
  ['--chats', withChats],
  ...[...WHOLE_FLAGS].map(([flag, kind]) => withWhole(flag, kind)),
  ['--drive-id', (options, value) => ok({ ...options, driveIds: [...options.driveIds, value] })],
  ['--concurrency', withConcurrency],
  ['--convert-timeout', withConvertTimeout],
  ['--since', withSince],
  ['--since-days', withSinceDays],
  ['--max-age', withMaxAge],
  withKinds('only'),
  withKinds('skip'),
  ['--keep-runs', withKeepRuns],
  ['--timezone', withTimezone],
  ['--out', withOut],
  ['--older-than', withOlderThan],
  ['--prune-older-than', withPruneOlderThan],
  ['--prune-skip', withPruneSkip],
  ['--prune-keep-folder', (options, value) => ok({ ...options, pruneKeepFolders: [...(options.pruneKeepFolders ?? []), value] })],
  ['--prune-keep-list', (options, value) => ok({ ...options, pruneKeepList: value })],
]);

const withValue = (options: Options, flag: string, value: string): Result<Options, OptionsError> => (VALUE_FLAGS.get(flag) ?? withSize)(options, value);

// What each flag that takes no value sets, one row a flag and one for each short form.
const FLAGS: ReadonlyMap<string, Partial<Options>> = new Map<string, Partial<Options>>([
  ['--dry-run', { dryRun: true }],
  ['--refresh', { refresh: true }],
  ['--mailbox', { mailbox: true }],
  ['--people', { people: true }],
  ['--calendar', { calendar: true }],
  ['--onedrive', { onedrive: true }],
  ['--yes', { assumeYes: true }],
  ['-y', { assumeYes: true }],
  ['--help', { help: true }],
  ['-h', { help: true }],
  ['--version', { version: true }],
]);

const withFlag = (options: Options, flag: string): Result<Options, OptionsError> => {
  const set = FLAGS.get(flag);
  return set === undefined ? err({ kind: 'bad-option', message: `unknown option: ${flag}` }) : ok({ ...options, ...set });
};

const GET_TAKES = 'get expects the address of a file, or the id or the address of a mail';

// The one value after `get`. An address that is neither a file nor a mail is refused here, by where
// it points, rather than tried as the id of a mail and reported as a mail nobody found.
const withTarget = (options: Options, token: string): Result<Options, OptionsError> => {
  const target = parseGetTarget(token);
  if (target.ok) return ok({ ...options, target: target.value });
  if (target.error.kind === 'empty') return err({ kind: 'bad-option', message: GET_TAKES });
  return err({
    kind: 'bad-option',
    message: `get does not know the address at ${target.error.host}: give an address on SharePoint or OneDrive, or of a mail in Outlook on the web`,
  });
};

const takesTarget = (options: Options): boolean => options.command === 'get' && options.target === undefined;

const COMMANDS: ReadonlySet<string> = new Set<Command>(['sync', 'update', 'get', 'prune']);

const parseWord = (options: Options, token: string): Result<Options, OptionsError> => {
  if (COMMANDS.has(token)) return ok({ ...options, command: token as Command });
  return takesTarget(options) ? withTarget(options, token) : err({ kind: 'bad-option', message: `unexpected argument: ${token}` });
};

const parseToken = (options: Options, token: string, value: string | undefined): Result<Options, OptionsError> => {
  if (!token.startsWith('-')) return parseWord(options, token);
  if (!FLAGS_WITH_VALUE.has(token)) return withFlag(options, token);
  return value === undefined ? err({ kind: 'bad-option', message: `${token} expects a value` }) : withValue(options, token, value);
};

// Checked once every token is read, since `--max-age 60 update` names the command after the flag.
// Whether the line names a source to sync, which `get` does not take: it fetches one thing.
const namesSource = (options: Options): boolean =>
  [options.mailbox, options.people, options.calendar, options.onedrive, options.every.length > 0, options.driveIds.length > 0].includes(true) ||
  [options.siteId, options.siteUrl, options.groupId, options.todoListId, options.teamId, options.notebookId, options.listsSite, options.planId].some(
    (named) => named !== undefined
  );

// The flags that `get` uses: the folder of the note, and the conversion of the one file. Find the
// flags by their names, not by their values, because `--concurrency 4` gives the default value.
const GET_FLAGS: ReadonlySet<string> = new Set(['--out', '--max-size-mb', '--convert-timeout', '--help', '-h']);

// With no address, a request for help still wins: `ask-marcel-office-sync get --help` asks for the usage.
const checkedGet = (options: Options, named: ReadonlyArray<string>): Result<Options, OptionsError> => {
  if (options.target === undefined) return options.help ? ok(options) : err({ kind: 'bad-option', message: GET_TAKES });
  if (namesSource(options)) return err({ kind: 'bad-option', message: 'get takes one address or id, and no source' });
  const unused = named.find((token) => token.startsWith('-') && !GET_FLAGS.has(token));
  return unused === undefined ? ok(options) : err({ kind: 'bad-option', message: `${unused} does not work with get` });
};

// The flags that `prune` uses: the number, what to keep, a dry run, the folder and its zone, and the
// days of change files to keep.
const PRUNE_FLAGS: ReadonlySet<string> = new Set([
  '--older-than',
  '--prune-skip',
  '--prune-keep-folder',
  '--prune-keep-list',
  '--dry-run',
  '--out',
  '--timezone',
  '--keep-runs',
  '--help',
  '-h',
]);

// A prune reads no source, so it takes no source and none of the options of a sync.
const checkedPrune = (options: Options, named: ReadonlyArray<string>): Result<Options, OptionsError> => {
  if (namesSource(options)) return err({ kind: 'bad-option', message: 'prune takes no source' });
  if (options.pruneOlderThan !== undefined) return err({ kind: 'bad-option', message: '--prune-older-than does not work with prune: give --older-than' });
  const unused = named.find((token) => token.startsWith('-') && !PRUNE_FLAGS.has(token));
  return unused === undefined ? ok(options) : err({ kind: 'bad-option', message: `${unused} does not work with prune` });
};

// What a sync leaves out and keeps is kept with the number, so it needs a number in the same command.
const checkedPruneKeep = (options: Options): Result<Options, OptionsError> => {
  if (typeof options.pruneOlderThan === 'number') return ok(options);
  const alone = [options.pruneSkip === undefined ? undefined : '--prune-skip', options.pruneKeepFolders === undefined ? undefined : '--prune-keep-folder'].find(Boolean);
  return alone === undefined ? ok(options) : err({ kind: 'bad-option', message: `${alone} works only with prune or --prune-older-than` });
};

const checkedCommand = (options: Options, named: ReadonlyArray<string>): Result<Options, OptionsError> => {
  if (options.olderThan !== undefined && options.command !== 'prune') return err({ kind: 'bad-option', message: '--older-than works only with prune' });
  if (options.command === 'prune') return checkedPrune(options, named);
  return options.command === 'get' ? checkedGet(options, named) : checkedPruneKeep(options);
};

// Before, the last command word replaced the first, and `ask-marcel-office-sync update get <address>` ran a get.
const checked = (options: Options, named: ReadonlyArray<string>): Result<Options, OptionsError> => {
  const commands = named.filter((token) => COMMANDS.has(token));
  if (commands.length > 1) return err({ kind: 'bad-option', message: `give only one command, not ${commands[0]} and ${commands[1]}` });
  if (options.maxAgeMinutes !== undefined && options.command !== 'update') return err({ kind: 'bad-option', message: '--max-age works only with update' });
  if (options.scope !== undefined && options.command !== 'update') return err({ kind: 'bad-option', message: '--only and --skip work only with update' });
  if (options.since !== undefined && options.sinceDays !== undefined) return err({ kind: 'bad-option', message: 'give --since or --since-days, not both' });
  return checkedCommand(options, named);
};

// Only a sync that can ask questions has a person at the computer. An `update`, a `get` or a run
// with `--yes` can run with no person, so a lapsed sign-in must stop it, not wait for a browser.
export const asksAPerson = (options: Options): boolean => options.command === 'sync' && !options.assumeYes;

// The command a run that writes holds the knowledge base under. A dry run writes nothing, so it
// takes no lock and can run beside another ask-marcel-office-sync.
export const lockCommand = (options: Options): Command | undefined => (options.dryRun ? undefined : options.command);

export const parseOptions = (argv: ReadonlyArray<string>): Result<Options, OptionsError> => {
  let options = DEFAULTS;
  // The flags and the command words of the line, in their order. The value of a flag is not in it.
  const named: string[] = [];
  const single: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? '';
    const parsed = parseToken(options, token, argv[index + 1]);
    if (!parsed.ok) return parsed;
    options = parsed.value;
    if (token.startsWith('-') || COMMANDS.has(token)) named.push(token);
    if (!FLAGS_WITH_VALUE.has(token)) continue;
    index += 1;
    if (holdsOnePlace(token, argv[index] ?? '')) single.push(token);
  }
  const twice = givenTwice(single, options.command === 'sync');
  return twice === undefined ? checked(options, named) : err({ kind: 'bad-option', message: twice });
};

export const USAGE = [
  'Usage: ask-marcel-office-sync [update] [options]',
  '       ask-marcel-office-sync get <address, id or path> [--out <folder>] [--max-size-mb <n>] [--convert-timeout <seconds>]',
  '       ask-marcel-office-sync prune --older-than <days> [--dry-run] [--prune-skip <kinds>] [--prune-keep-folder <name>] [--prune-keep-list <file>]',
  '',
  '  update              sync every source already in the export folder, without asking anything',
  '  get <address|id>    fetch one thing into the Picked folder and print the path of its note:',
  '                      the address of one file on SharePoint or OneDrive, or the id, the',
  '                      Message-ID or the Outlook address of a mail (the whole conversation),',
  '                      or the path of a file on the disk (read with no sign-in)',
  '  --site-id <id>      sync this site without showing the picker',
  '  --site-url <url>    sync the site at this address (for sites the search index misses)',
  '  --drive-id <id>     sync only this library; repeat for several',
  '  --mailbox           sync your Outlook mailbox without showing the picker',
  '  --people            sync the people directory, everyone in your Teams, without the picker: one call for each',
  '                      person. An update takes it only with this flag or with --only people',
  '  --calendar          sync your Outlook calendar without showing the picker',
  '  --since <day|all>   reach back to this day, or through everything, and keep it for every later run',
  '                      a date as YYYY-MM-DD: --since 2026-01-31, or --since all',
  '  --since-days <n>    reach back n days from the day of each run, and keep the count for every later run',
  '                      a whole number from 0 to 36500: --since-days 7; not with --since',
  '  --max-age <minutes> with update: do nothing if the last update started less than this many minutes ago',
  '  --only <kinds>      with update: sync only these kinds of source, with commas: mailbox,chats,team',
  '  --skip <kinds>      with update: leave these kinds of source out, with commas: lists,plan',
  '  --keep-runs <days>  keep the change and problem files of kb/_runs/ for this many days (default 7)',
  '  prune --older-than <days>',
  '                      delete each note, and its files, that stopped being live more than this many days ago',
  '                      (no Graph call; with no number, the number that --prune-older-than kept)',
  '  --prune-older-than <days|off>',
  '                      prune after this sync and after each later sync, and keep the number; off removes it',
  '  --prune-skip <kinds>',
  '                      leave these kinds out of the prune, with commas: site,notebook (kept with the number)',
  '  --prune-keep-folder <name>',
  '                      keep the threads of this mail folder; repeat for more folders (kept with the number)',
  '  --prune-keep-list <file>',
  '                      keep each unit of this file, one "<source_kind> <source> <key>" a line (read at each prune)',
  '  --out <folder>      write the knowledge base to this folder (default kb, or KB_ROOT)',
  '  --dry-run           show what would be done, write nothing',
  '  --max-size-mb <n>   skip files larger than this (default 50)',
  '  --concurrency <n>   how many items to convert at once (default 4)',
  '  --convert-timeout <seconds>',
  '                      stop the conversion of one file after this time, and try it again next run (default 120)',
  '  --group-id <id>     sync one group inbox, by its id or its address, without the picker',
  '  --todo-list <name>  sync one To Do list, by its name or its id, without the picker',
  '  --team <name>       sync every channel of one Team, by its name or its id, without the picker',
  '  --notebook <name>   sync one OneNote notebook, by its name or its id, without the picker',
  '  --lists <site>      sync the lists of one SharePoint site, by its name, id or address, without the picker',
  '  --lists all         sync the lists of every SharePoint site (not Loop, not OneDrive)',
  '  --plan <title>      sync one Planner plan, by its title or its id, without the picker',
  '  --chat <name>       sync one Teams chat, by its topic, by a person in it or by its id, and keep it for update',
  '  --sites all         sync every SharePoint site with all its libraries (not Loop, not OneDrive)',
  '  --loop all          sync every Loop workspace',
  '  --onedrive          sync your OneDrive',
  '  --teams all         sync every Team with all its channels',
  '  --groups all        sync every group inbox',
  '  --todo-lists all    sync every To Do list, and with each later update the lists made since',
  '  --notebooks all     sync every OneNote notebook',
  '  --plans all         sync every Planner plan',
  '  --chats all         sync every Teams chat: one-to-one, group and meeting chats',
  '                      source flags combine: ask-marcel-office-sync --teams all --sites all --mailbox syncs all three.',
  '                      a flag that names one source takes one name: for two teams, run the command one time for each',
  '  --refresh           list the sites afresh instead of showing the ones last seen',
  '  --timezone <zone>   IANA zone the knowledge base counts its days in, and keep it for every later run',
  "                      (default the zone an earlier run kept, else this machine's)",
  '  --yes, -y           take the saved choices instead of asking; a site named alone gives all its libraries',
  '  --version           print the version and do nothing else',
  '  --help, -h          print this and do nothing else',
].join('\n');
