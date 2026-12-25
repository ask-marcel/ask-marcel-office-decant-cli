import { isSettingsFile, parseKeptPrune, parseKeptRules, unknownPruneValue, windowRefusal, withKeptPrune } from '../domain/prune-settings.ts';
import { parseKeepList } from '../domain/prune-rule.ts';
import type { Files } from '../use-cases/ports/files.ts';
import type { PruneRequest } from '../use-cases/run-prune.ts';
import { readSettings } from './old-names.ts';
import type { KeptPrune, UnknownPruneValue } from '../domain/prune-settings.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { SETTINGS_FILE, parseSettings } from '../domain/sync-window.ts';
import type { Options } from './options.ts';

// What a run does about prune: the prune of this run, if any, and the settings file to write, when the
// run keeps or removes a number.
export type PrunePlan = { readonly prune?: KeptPrune; readonly settings?: string };

const keptSinceDays = (text: string | undefined): number | undefined => {
  const reach = text === undefined ? undefined : parseSettings(text);
  return reach?.ok === true && typeof reach.value !== 'string' ? reach.value.days : undefined;
};

// What a prune leaves out and keeps: what the command line names, and for the rest what the settings say, also when they
// keep no number.
const rulesOf = (options: Options, text: string | undefined): Omit<KeptPrune, 'days'> => {
  const kept = parseKeptRules(text);
  return { skip: options.pruneSkip ?? kept.skip, keepFolders: options.pruneKeepFolders ?? kept.keepFolders };
};

// The number a prune command runs with: the one it gives, else the one an update kept.
const forPrune = (options: Options, kept: KeptPrune | undefined, text: string | undefined): Result<KeptPrune, string> => {
  const days = options.olderThan ?? kept?.days;
  if (days === undefined) return err('prune needs --older-than <days>, or a number that update --prune-older-than kept');
  return ok({ days, ...rulesOf(options, text) });
};

// The number a sync prunes with after its run, and the settings it keeps: a number given is kept with
// what it leaves out and keeps, by the command line or by the settings before it, off removes it, and none given uses the kept one. A dry run keeps nothing.
const forSync = (options: Options, kept: KeptPrune | undefined, text: string | undefined): PrunePlan => {
  const given = options.pruneOlderThan;
  if (given === 'off') return options.dryRun ? {} : { settings: withKeptPrune(text, 'off') };
  if (given === undefined) return kept === undefined ? {} : { prune: kept };
  const prune = { days: given, ...rulesOf(options, text) };
  return options.dryRun ? { prune } : { prune, settings: withKeptPrune(text, prune) };
};

const namedPrune = (options: Options): { readonly days: number | 'off'; readonly option: string } | undefined => {
  if (options.olderThan !== undefined) return { days: options.olderThan, option: '--older-than' };
  return options.pruneOlderThan === undefined ? undefined : { days: options.pruneOlderThan, option: '--prune-older-than' };
};

// Refused before anything is read or written: a window wider than the prune number, a day given by hand
// before the prune limit, and a prune command with no number at all.
export const prunePlanOf = (options: Options, text: string | undefined, today: string, settingsFile: string): Result<PrunePlan, string> => {
  const kept = parseKeptPrune(text);
  if (options.command === 'get') return ok({});
  const named = namedPrune(options);
  const refusal = windowRefusal({
    settingsFile,
    today,
    ...(options.since === undefined ? {} : { namedSince: options.since }),
    ...(options.sinceDays === undefined ? {} : { namedSinceDays: options.sinceDays }),
    ...(keptSinceDays(text) === undefined ? {} : { keptSinceDays: keptSinceDays(text) }),
    ...(named === undefined ? {} : { namedPrune: named }),
    ...(kept === undefined ? {} : { keptPrune: kept.days }),
  });
  if (refusal !== undefined) return err(refusal);
  if (options.command !== 'prune') return ok(forSync(options, kept, text));
  const prune = forPrune(options, kept, text);
  return prune.ok ? ok({ prune: prune.value }) : prune;
};

// The prune of a run, ready to hand to the run: the plan with the keep list read, and where the settings
// go when the run keeps or removes a number.
export type PreparedPrune = { readonly request?: PruneRequest; readonly settings?: { readonly path: string; readonly text: string } };

const keepListOf = async (files: Pick<Files, 'readText'>, file: string | undefined): Promise<Result<ReadonlySet<string>, string>> => {
  if (file === undefined) return ok(new Set());
  const text = await files.readText(file);
  if (!text.ok) return err(`--prune-keep-list: ask-marcel-office-sync cannot read ${file}: ${text.error.message}`);
  const list = parseKeepList(text.value);
  return list.ok ? list : err(`--prune-keep-list: line ${list.error.line} of ${file} is not "<source_kind> <source> <key>"`);
};

const damaged = (path: string): string =>
  `${path} is damaged, so ask-marcel-office-sync does not know any more how far back the runs reach, in which time zone they count the days, and what a prune leaves out. ` +
  'No note was copied, moved or deleted. Put an earlier version of this file back, then run again. If you have none, the next run must be ' +
  '"ask-marcel-office-sync update --since <day>", with each other choice that you had made: --timezone, --prune-older-than with --prune-skip and --prune-keep-folder, --todo-lists all. ' +
  'Delete this file, then run that. Prune only after it: without this file, a prune leaves out only what its own options name.';

const unknownValue = (path: string, { key, value, known }: UnknownPruneValue): string =>
  `"${key}" in ${path} is ${value}, and ask-marcel-office-sync knows only ${known}. A run that passes over it could delete what you want to keep. ` +
  'No note was copied, moved or deleted. Correct the value in this file, then run again.';

// What the kept file says that no run can follow. `--prune-older-than off` takes the prune keys out, and a get
// prunes nothing, so neither of them asks what they say.
const settingsRefusal = (options: Options, path: string, text: string): string | undefined => {
  if (!isSettingsFile(text)) return damaged(path);
  if (options.command === 'get' || options.pruneOlderThan === 'off') return undefined;
  const unknown = unknownPruneValue(text);
  return unknown === undefined ? undefined : unknownValue(path, unknown);
};

// Read and checked before any Graph call, so a refusal costs nothing.
export const preparePrune = async (options: Options, kbRoot: string, files: Pick<Files, 'readText'>, today: string): Promise<Result<PreparedPrune, string>> => {
  const path = `${kbRoot}/${SETTINGS_FILE}`;
  const kept = await readSettings(files, kbRoot);
  // Read as none, a prune would delete by other rules than the ones that are kept.
  if (!kept.ok && kept.error.kind !== 'not-found')
    return err(`ask-marcel-office-sync cannot read ${kept.error.path}: ${kept.error.message}. Close each program that uses this file, then run again.`);
  // Read as none, it would do the same, and count the days in the zone of this computer.
  const refusal = kept.ok ? settingsRefusal(options, kept.value.path, kept.value.text) : undefined;
  if (refusal !== undefined) return err(refusal);
  const planned = kept.ok ? prunePlanOf(options, kept.value.text, today, kept.value.path) : prunePlanOf(options, undefined, today, path);
  if (!planned.ok) return planned;
  const keepList = await keepListOf(files, options.pruneKeepList);
  if (!keepList.ok) return keepList;
  const { prune, settings } = planned.value;
  return ok({
    ...(prune === undefined ? {} : { request: { ...prune, dryRun: options.dryRun, keepList: keepList.value } }),
    ...(settings === undefined ? {} : { settings: { path, text: settings } }),
  });
};
