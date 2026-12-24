import { RUNS_FOLDER, runFolderName } from '../domain/change-row.ts';
import { PROBLEM_FILE, problemLines } from '../domain/problem-row.ts';
import type { ReportEntry, ReportNotes } from '../domain/report.ts';
import { err, ok } from '../domain/result.ts';
import type { AppendText } from './ports/files.ts';
import type { RecordProblems } from './ports/record-problems.ts';

// `onDisk` makes a change of the disk for a source: one that had to stop begins none, and waits for the one that
// it had begun. Absent, each change is made.
export type ProblemLogDeps = { readonly appendText: AppendText; readonly kbRoot: string; readonly onDisk?: <T>(change: () => Promise<T>) => Promise<T> };

// The problem file of one run while its sources write. `lines` is what is on disk so far, for the
// writer that ends the file.
export type ProblemLog = { readonly record: RecordProblems; readonly lines: () => ReadonlyArray<string> };

export type OpenProblemLog = (input: { readonly startedAt: string; readonly dryRun: boolean }) => ProblemLog;

type Seen = { readonly skipped: WeakSet<ReportEntry>; readonly failed: WeakSet<ReportEntry>; readonly gaveUp: WeakSet<ReportEntry> };

// A source hands over all it reported so far at each save: only what is new since is made into lines.
const newSince = (seen: Seen, notes: ReportNotes, later: ReadonlyArray<ReportEntry>): ReportNotes => ({
  ...notes,
  skipped: notes.skipped.filter((entry) => !seen.skipped.has(entry) && !later.includes(entry)),
  failed: notes.failed.filter((entry) => !seen.failed.has(entry) && !later.includes(entry)),
  gaveUp: notes.gaveUp?.filter((entry) => !seen.gaveUp.has(entry)),
});

const remember = (seen: Seen, notes: ReportNotes): void => {
  for (const entry of notes.skipped) seen.skipped.add(entry);
  for (const entry of notes.failed) seen.failed.add(entry);
  for (const entry of notes.gaveUp ?? []) seen.gaveUp.add(entry);
};

const textOf = (lines: ReadonlyArray<string>): string => lines.map((line) => `${line}\n`).join('');

export const createOpenProblemLog =
  ({ appendText, kbRoot, onDisk = async (change) => change() }: ProblemLogDeps): OpenProblemLog =>
  ({ startedAt, dryRun }) => {
    const path = `${kbRoot}/${RUNS_FOLDER}/${runFolderName(startedAt)}/${PROBLEM_FILE}`;
    const written = new Set<string>();
    const seen: Seen = { skipped: new WeakSet(), failed: new WeakSet(), gaveUp: new WeakSet() };
    return {
      record: async ({ later = [], ...source }, landed) => {
        const notes = newSince(seen, source.notes, later);
        const lines = dryRun ? [] : problemLines(startedAt, [{ ...source, notes }]).filter((line) => !written.has(line));
        const known = (): void => {
          remember(seen, notes);
          for (const line of lines) written.add(line);
          landed?.();
        };
        if (lines.length === 0) {
          known();
          return ok(undefined);
        }
        // What is on disk is known inside the change: the end of the file leaves out no row of a source that
        // had to stop while the row was on its way.
        const appended = await onDisk(async () => {
          const done = await appendText(path, textOf(lines));
          if (done.ok) known();
          return done;
        });
        return appended.ok ? ok(undefined) : err({ step: 'recordProblems', cause: appended.error.kind, message: appended.error.message });
      },
      lines: () => [...written],
    };
  };
