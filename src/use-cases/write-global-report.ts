import type { SourceSection, StaleSource } from '../domain/global-report.ts';
import { renderGlobalReport, sameReport, withNewSources } from '../domain/global-report.ts';
import { sourceKey, sourceLabel } from '../domain/sync-state.ts';
import type { StuckFiles } from './aside-ledger.ts';
import type { ListSyncedSources } from './list-synced-sources.ts';
import type { Clock } from './ports/clock.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { SourceRun } from './sync-site.ts';
import type { NewSources } from '../domain/new-sources.ts';
import { countsLine } from './sync-site.ts';

export type WriteGlobalReportDeps = {
  readonly files: Files;
  readonly clock: Clock;
  readonly logger: Logger;
  // What is already in `kb/`, so a source this run did not touch is named rather than left out.
  readonly listSyncedSources: ListSyncedSources;
  readonly kbRoot: string;
  // The files that would not move under the archive, still on disk. Absent, none are named.
  readonly stuckFiles?: StuckFiles;
  // What the last look for new sources found. Absent, or before the first look, the report says nothing of it.
  readonly newSources?: () => Promise<NewSources | undefined>;
};

// One file for the whole run, against one `_sync-report.md` per source. Same basename, one level up:
// a reader who knows the per-source file knows this one.
export const GLOBAL_REPORT_PATH = (kbRoot: string): string => `${kbRoot}/_sync-report.md`;

// Answers with the path it wrote, or nothing when it wrote nothing, so the caller can point a reader
// at the file without having to know where the knowledge base lives.
export type WriteGlobalReportInput = {
  readonly ran: ReadonlyArray<SourceRun>;
  readonly dryRun: boolean;
  // What the run stopped at, when it did not finish; the report says so rather than reading complete.
  readonly stopped?: string;
};

export type WriteGlobalReport = (input: WriteGlobalReportInput) => Promise<string | undefined>;

const section = (run: SourceRun): SourceSection => ({ source: run.source, counts: countsLine(run.summary), ...run.notes });

// A listing that cannot be read costs the tail, not the report: what this run did is already in hand,
// and losing it over a directory read would throw away the part that was actually measured.
const staleSources = async (deps: WriteGlobalReportDeps, ran: ReadonlyArray<SourceRun>): Promise<ReadonlyArray<StaleSource>> => {
  const known = await deps.listSyncedSources();
  if (!known.ok) return [];
  const touched = new Set(ran.map((run) => run.id));
  // By key, as the runs are named: a site's lists carry the site's id, and would otherwise be taken for
  // its libraries.
  return known.value.filter((source) => !touched.has(sourceKey(source))).map((source) => ({ name: sourceLabel(source), lastRun: source.lastRun }));
};

// Rewritten whole each run, so it is always the current view rather than a log that grows. A run that
// synced nothing writes nothing: quitting the picker should leave the last real report standing, and
// a dry run reports work that did not happen.
export const createWriteGlobalReport =
  (deps: WriteGlobalReportDeps): WriteGlobalReport =>
  async (input) => {
    if (input.dryRun || input.ran.length === 0) return undefined;
    const path = GLOBAL_REPORT_PATH(deps.kbRoot);
    const stale = await staleSources(deps, input.ran);
    const stuck = deps.stuckFiles === undefined ? { files: [] } : await deps.stuckFiles();
    const newSources = await deps.newSources?.();
    const report = renderGlobalReport({
      at: deps.clock.nowIso(),
      ran: input.ran.map(section),
      stale,
      stopped: input.stopped,
      stuck: stuck.files,
      stuckUnread: stuck.unreadable,
      newSources,
    });
    // Left as it is when it would say the same, so its time is that of the last run that changed it.
    const held = await deps.files.readText(path);
    if (held.ok && sameReport(held.value, report)) return path;
    const written = await deps.files.writeText(path, report);
    if (written.ok) return path;
    deps.logger.warn('global-report.failed', { cause: written.error.kind });
    return undefined;
  };

// Puts what the look found after the run in the report that the run wrote.
export const createReportNew =
  ({ files, logger, kbRoot }: Pick<WriteGlobalReportDeps, 'files' | 'logger' | 'kbRoot'>) =>
  async (sources: NewSources): Promise<void> => {
    const path = GLOBAL_REPORT_PATH(kbRoot);
    const held = await files.readText(path);
    if (!held.ok) return;
    const next = withNewSources(held.value, sources);
    if (next === held.value) return;
    const written = await files.writeText(path, next);
    if (!written.ok) logger.warn('global-report.failed', { cause: written.error.kind });
  };
