import { runTime } from './change-row.ts';
import { readableReason, saysNoAccess } from './report.ts';
import type { ReportEntry, ReportNotes } from './report.ts';
import type { SourceKind } from './sync-state.ts';

// What a run could not get, one line for each item, for programs to read. A field added here goes in
// `docs/problems-file.md` in the same change.
export const PROBLEM_FILE = 'problems.jsonl';
const VERSION = 1;

// `failed`: tried again by the next run. `given-up`: ran out of tries in this run. `no-access`: left in
// place, because the signed-in person cannot open it at the source.
export type ProblemList = 'failed' | 'given-up' | 'no-access';

// What one source left behind, as it reports it.
export type ProblemSource = { readonly kind: SourceKind | 'prune' | 'problems' | 'pages'; readonly source: string; readonly notes: ReportNotes };

// The same while the source runs. `later` are those of its notes that are about a whole library or channel that was
// refused: the next run asks for it again, and the first copy decides at the end of the source how it is told.
export type RunningProblems = ProblemSource & { readonly later?: ReadonlyArray<ReportEntry> };

// Graph's code for a 403, which is what a no-access entry stands for.
const NO_ACCESS_KIND = 'accessDenied';
// A reason that starts with the kind of its error, as `transient: timeout` or `write-failed: ...`.
const LEADING_KIND = /^([A-Za-z][\w-]*): /;

const kindOf = (list: ProblemList, reason: string): string => (list === 'no-access' ? NO_ACCESS_KIND : (LEADING_KIND.exec(reason)?.[1] ?? 'unknown'));

// Given up only in this run, as the report of the source names it: a caller with a cursor gets each
// item one time.
const listed = (notes: ReportNotes): ReadonlyArray<readonly [ProblemList, ReadonlyArray<ReportEntry>]> => [
  ['failed', notes.failed],
  ['given-up', notes.gaveUp ?? []],
  ['no-access', notes.skipped.filter((entry) => saysNoAccess(entry.reason))],
];

const lineOf = (run: string, source: ProblemSource, list: ProblemList, entry: ReportEntry): string =>
  JSON.stringify({
    version: VERSION,
    run,
    source_kind: source.kind,
    source: source.source,
    list,
    place: entry.place ?? null,
    day: entry.day ?? null,
    item: entry.item ?? entry.path,
    kind: kindOf(list, entry.reason),
    message: readableReason(entry.reason),
    message_id: entry.messageId ?? null,
    url: entry.url ?? null,
    // Left out of the line when the entry has none.
    chat_id: entry.chatId,
    team_id: entry.teamId,
    channel_id: entry.channelId,
  });

// The lines of the problem file, in the order the sources ran. Equal lines go in one time, as the
// report gives a repeated line one time.
export const problemLines = (at: string, sources: ReadonlyArray<ProblemSource>): ReadonlyArray<string> => {
  const run = runTime(at);
  const lines = sources.flatMap((source) => listed(source.notes).flatMap(([list, entries]) => entries.map((entry) => lineOf(run, source, list, entry))));
  return [...new Set(lines)];
};
