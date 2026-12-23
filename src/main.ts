#!/usr/bin/env bun
import { resolve } from 'node:path';
import { version } from '../package.json';
import { buildDeps } from './composition/build-deps.ts';
import type { BuiltDeps } from './composition/build-deps.ts';
import { EXIT_BAD_OPTIONS, EXIT_DONE, EXIT_LOCKED, EXIT_STOPPED, exitCodeOf, exitCodeOfGet, pruneExitCode } from './composition/exit-code.ts';
import { preparePrune } from './composition/prune-plan.ts';
import type { PreparedPrune } from './composition/prune-plan.ts';
import { dayIn } from './domain/zoned-day.ts';
import { readKeptConfig } from './composition/kept-zone.ts';
import { OLD_LOCK_FILE, takeOverOldFiles } from './composition/old-names.ts';
import { readConfig } from './composition/config.ts';
import type { Config, ConfigInput } from './composition/config.ts';
import { asksAPerson, lockCommand, parseOptions, USAGE } from './composition/options.ts';
import type { Options } from './composition/options.ts';
import { MB, runInputOf } from './composition/run-input.ts';
import { LOCK_FILE } from './domain/store-lock.ts';
import { formatError } from './domain/utilities/format-error.ts';
import { createSystemClock } from './infra/clock-system.ts';
import { createBunFiles } from './infra/files-bun.ts';
import { createLockFileAt, processAlive } from './infra/lock-file.ts';
import { moveToNew } from './infra/move-new.ts';
import { printLine } from './infra/output.ts';
import { createHoldStore } from './use-cases/hold-store.ts';
import type { HoldStore } from './use-cases/hold-store.ts';

// How a command ended, and what it still does when the knowledge base is free for another run.
type Ended = { readonly code: number; readonly after?: (hold: HoldStore) => Promise<void> };

// The exit code of a run that the files under the old name stop, or nothing when the run can go on. Only
// a run that holds the knowledge base asks: of two starts, the second could take what the first one left
// at the old name for the settings.
const refusedByOldFiles = async (kbRoot: string): Promise<number | undefined> => {
  const taken = await takeOverOldFiles({ files: { ...createBunFiles(), move: moveToNew }, oldLock: createLockFileAt(`${kbRoot}/${OLD_LOCK_FILE}`), alive: processAlive, kbRoot });
  if (taken.ok) return undefined;
  printLine(taken.error.message);
  return taken.error.kind === 'held' ? EXIT_LOCKED : EXIT_STOPPED;
};

// The settings are read here, after a run that writes gave them their new name.
const start = async (options: { readonly value: Options }, input: ConfigInput): Promise<Ended> => {
  const config = await readKeptConfig(input, createBunFiles());
  const pruning = await preparePrune(options.value, config.kbRoot, createBunFiles(), dayIn(new Date().toISOString(), config.timezone));
  if (pruning.ok) return work(options, config, pruning.value);
  printLine(pruning.error);
  return { code: EXIT_BAD_OPTIONS };
};

const run = async (): Promise<number> => {
  const options = parseOptions(process.argv.slice(2));
  if (!options.ok) {
    printLine(`${options.error.message}\n\n${USAGE}`);
    return EXIT_BAD_OPTIONS;
  }
  // Asked for, so answering it is success. It used to fall to the branch above and exit 2, which
  // reads as a broken install to anything that checks.
  if (options.value.help) {
    printLine(USAGE);
    return EXIT_DONE;
  }
  if (options.value.version === true) {
    printLine(version);
    return EXIT_DONE;
  }
  const input: ConfigInput = {
    env: process.env,
    out: options.value.out,
    platform: process.platform,
    resolvePath: resolve,
    getsOne: options.value.command === 'get',
    interactive: asksAPerson(options.value),
    timezone: options.value.timezone,
    convertTimeoutSeconds: options.value.convertTimeoutSeconds,
    machineTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  const { kbRoot, rootRefusal } = readConfig(input);
  if (rootRefusal !== undefined) {
    printLine(rootRefusal);
    return EXIT_BAD_OPTIONS;
  }
  // A dry run writes nothing, so it moves no file and no lock stops it.
  const command = lockCommand(options.value);
  if (command === undefined) return (await start(options, input)).code;
  // One ask-marcel-office-sync process on one knowledge base: a run that writes holds it until its end.
  const lock = createLockFileAt(`${kbRoot}/${LOCK_FILE}`);
  const hold = createHoldStore({ lock, alive: processAlive, pid: process.pid, clock: createSystemClock(), kbRoot });
  const held = await hold(command, async (): Promise<Ended> => {
    const refused = await refusedByOldFiles(kbRoot);
    return refused === undefined ? start(options, input) : { code: refused };
  });
  if (held.ok) {
    await held.value.after?.(hold);
    return held.value.code;
  }
  printLine(held.error.message);
  return held.error.kind === 'held' ? EXIT_LOCKED : EXIT_STOPPED;
};

// The prune number a run keeps or removes, kept while the run holds the knowledge base.
const keepPrune = async (deps: BuiltDeps, pruning: PreparedPrune): Promise<void> => {
  if (pruning.settings === undefined) return;
  const kept = await createBunFiles().writeText(pruning.settings.path, pruning.settings.text);
  if (!kept.ok) deps.logger.warn('prune.unkept', { cause: kept.error.kind });
};

// `ask-marcel-office-sync prune`: the request always has a number here, since a prune with none was refused before.
const prune = async (deps: BuiltDeps, options: Options, pruning: PreparedPrune): Promise<number> => {
  if (pruning.request === undefined) return EXIT_BAD_OPTIONS;
  const pruned = await deps.runPrune({ ...pruning.request, keepRunsDays: options.keepRunsDays });
  if (!pruned.ok) printLine(`failed at ${pruned.error.step}: ${pruned.error.message}`);
  return pruneExitCode(pruned);
};

// Takes the parsed options as `run` holds them, so the lines below read as they did before the lock.
const work = async (options: { readonly value: Options }, config: Config, pruning: PreparedPrune): Promise<Ended> => {
  const deps = buildDeps(config);
  await keepPrune(deps, pruning);
  if (options.value.command === 'prune') return { code: await prune(deps, options.value, pruning) };
  // One thing fetched: the path of its note is the whole answer, alone on stdout for a caller to read.
  if (options.value.command === 'get' && options.value.target !== undefined) {
    const got = await deps.getOne({ target: options.value.target, maxBytes: options.value.maxSizeMb * MB });
    printLine(got.ok ? got.value.path : `failed at ${got.error.step}: ${got.error.message}`);
    return { code: exitCodeOfGet(got) };
  }
  const input = runInputOf(options.value, pruning.request);
  const summaries = await deps.runSync(input);
  if (!summaries.ok) printLine(`failed at ${summaries.error.step}: ${summaries.error.message}`);
  return { code: exitCodeOf(summaries), after: async (hold) => deps.tellNew({ input, ran: summaries, hold }) };
};

try {
  process.exit(await run());
} catch (error) {
  printLine(`crashed (unexpected): ${formatError(error)}`);
  process.exit(EXIT_STOPPED);
}
