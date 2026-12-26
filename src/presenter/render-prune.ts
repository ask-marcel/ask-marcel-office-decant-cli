import type { PruneLine, SourcePruned } from '../domain/prune-summary.ts';

const KB = 1024;
const MB = KB * KB;

// A size as a person reads it: bytes, then KB, then MB with one decimal.
export const renderBytes = (bytes: number): string => {
  if (bytes < KB) return `${bytes} bytes`;
  return bytes < MB ? `${(bytes / KB).toFixed(1)} KB` : `${(bytes / MB).toFixed(1)} MB`;
};

// The action padded, so the paths of a dry run start in one column.
export const renderPruneLine = (line: PruneLine): string => `  ${line.action.padEnd(5)}  ${line.path} (${line.why})`;

const counts = (pruned: number, kept: number, bytes: number, stuck: number, dryRun: boolean): string => {
  const done = dryRun ? `${pruned} to prune, ${kept} kept by a rule, ${renderBytes(bytes)} to free` : `${pruned} pruned, ${kept} kept by a rule, ${renderBytes(bytes)} freed`;
  if (stuck === 0) return done;
  const files = stuck === 1 ? 'file' : 'files';
  return `${done}, ${stuck} ${files} not deleted (kept in .sync-aside.json for the next run)`;
};

export const renderPruneSource = (pruned: SourcePruned, dryRun: boolean): string => `${pruned.source}: ${counts(pruned.pruned, pruned.kept, pruned.bytes, pruned.stuck, dryRun)}`;

// Microsoft 365 has the note itself, and nobody has what a person wrote into it.
export const renderPruneOwnWords = (dryRun: boolean): string =>
  dryRun
    ? 'What you wrote into these notes yourself would be deleted with them, with no copy in _archive/.'
    : 'What you had written into these notes yourself was deleted with them, with no copy in _archive/.';

export const renderPruneTotal = (all: ReadonlyArray<SourcePruned>, dryRun: boolean): string => {
  const sum = (field: 'pruned' | 'kept' | 'bytes' | 'stuck'): number => all.reduce((total, one) => total + one[field], 0);
  return `${dryRun ? 'prune (dry run)' : 'prune'}: ${counts(sum('pruned'), sum('kept'), sum('bytes'), sum('stuck'), dryRun)}`;
};
