import type { PruneKind } from '../domain/prune-settings.ts';
import { limitDay } from '../domain/prune-rule.ts';
import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import { dayOf, startDay } from '../domain/sync-window.ts';
import type { Reach } from '../domain/sync-window.ts';
import { createOwnerOf } from './folder-owner.ts';
import type { PruneDisk } from './ports/prune-disk.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import { mailboxPrunes } from './prune-mailbox.ts';
import { calendarPrunes } from './prune-calendar.ts';
import { planPrunes, todoPrunes } from './prune-tasks.ts';
import { archivePrunes, pickedPrunes } from './prune-folders.ts';
import { chatsPrunes } from './prune-chats.ts';
import { groupPrunes } from './prune-group.ts';
import { libraryPrunes } from './prune-library.ts';
import { notebookPrunes } from './prune-notebook.ts';
import { teamPrunes } from './prune-team.ts';
import type { TaskPruneDeps } from './prune-tasks.ts';
import { pruneSource } from './prune-steps.ts';
import type { SourcePrune, SourcePruned } from './prune-steps.ts';
import type { WriteDown } from './put-aside.ts';

export type PruneInput = {
  // Units that stopped being live more than this many days before the day of the run are deleted.
  readonly days: number;
  readonly dryRun: boolean;
  readonly skip: ReadonlyArray<PruneKind>;
  readonly keepFolders: ReadonlyArray<string>;
  readonly keepList: ReadonlySet<string>;
  // Where the row of each pruned unit goes, before the state that drops it is saved.
  readonly recordChanges?: RecordChanges;
};

export type PruneDeps = Omit<TaskPruneDeps, 'reach'> & {
  readonly disk: PruneDisk;
  readonly owesDelete: WriteDown;
  // The day of the run, in the zone of the knowledge base.
  readonly today: () => string;
  // The first day or the count of days that the knowledge base keeps.
  readonly storedSince?: () => Promise<Result<Reach | undefined, StepError>>;
};

export type Prune = (input: PruneInput) => Promise<Result<ReadonlyArray<SourcePruned>, StepError>>;

// The first day folder of the archive that a prune on this day leaves: every one when there is no prune, or not of the archive.
export const archiveKeptFrom = (today: string, prune: Pick<PruneInput, 'days' | 'skip'> | undefined): string =>
  prune === undefined || prune.skip.includes('archive') ? '' : limitDay(prune.days, today);

// `gone` is the notes of the units the sources before it delete in this run.
type Finder = (deps: PruneDeps & TaskPruneDeps, input: PruneInput, limit: string, gone: ReadonlySet<string>) => Promise<ReadonlyArray<SourcePrune>>;

// Each kind of source a prune knows, in the order the summary lines come.
const FINDERS: ReadonlyArray<readonly [PruneKind, Finder]> = [
  ['mailbox', async (deps, input, limit) => mailboxPrunes(deps, input.keepFolders, limit)],
  ['calendar', async (deps, _input, limit) => calendarPrunes(deps, limit)],
  ['todo', async (deps, _input, limit) => todoPrunes(deps, limit)],
  ['plan', async (deps, _input, limit) => planPrunes(deps, limit)],
  ['group', async (deps, _input, limit) => groupPrunes(deps, limit)],
  ['chats', async (deps, _input, limit) => chatsPrunes(deps, limit)],
  ['team', async (deps, _input, limit) => teamPrunes(deps, limit)],
  ['notebook', async (deps, _input, limit) => notebookPrunes(deps, limit)],
  ['site', async (deps, _input, limit, gone) => libraryPrunes(deps, false, limit, gone)],
  ['loop', async (deps, _input, limit, gone) => libraryPrunes(deps, true, limit, gone)],
  ['archive', async (deps) => archivePrunes(deps)],
  ['picked', async (deps) => pickedPrunes(deps)],
];

// None when no day is kept, or one that does not read: the next run then asks for it, or says so.
const keptReach = async (deps: PruneDeps): Promise<Pick<TaskPruneDeps, 'reach'>> => {
  const kept = await deps.storedSince?.();
  return kept?.ok === true && kept.value !== undefined ? { reach: { since: dayOf(startDay(kept.value, deps.today())) } } : {};
};

// No Graph call: a prune reads the states of the knowledge base and deletes what they say is old. A
// source that stops stops the run there, and the sources before it keep what they did.
export const createPrune = (given: PruneDeps): Prune => {
  const deps: PruneDeps = { ownerOf: createOwnerOf({ files: given.files, tree: given.disk.tree, kbRoot: given.kbRoot }), ...given };
  return async (input) => {
    const limit = limitDay(input.days, deps.today());
    const rules = { limit, keepList: input.keepList, dryRun: input.dryRun, recordChanges: input.recordChanges };
    const finding = { ...deps, ...(await keptReach(deps)) };
    const done: SourcePruned[] = [];
    for (const [kind, find] of FINDERS) {
      if (input.skip.includes(kind)) continue;
      const gone = new Set(done.flatMap((source) => source.lines.flatMap((line) => (line.action === 'prune' ? [line.path] : []))));
      for (const source of await find(finding, input, limit, gone)) {
        const pruned = await pruneSource(deps, rules, source);
        if (!pruned.ok) return pruned;
        done.push(pruned.value);
      }
    }
    return ok(done);
  };
};
