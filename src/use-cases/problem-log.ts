import { RUNS_FOLDER, runFolderName } from '../domain/change-row.ts';
import { PROBLEM_FILE, problemLines } from '../domain/problem-row.ts';
import type { ReportEntry, ReportNotes } from '../domain/report.ts';
import { err, ok } from '../domain/result.ts';
import type { AppendText } from './ports/files.ts';
import type { RecordProblems } from './ports/record-problems.ts';

export type ProblemLogDeps = { readonly appendText: AppendText; readonly kbRoot: string };

// The problem file of one run while its sources write. `lines` is what is on disk so far, for the
// writer that ends the file.
export type ProblemLog = { readonly record: RecordProblems; readonly lines: () => ReadonlyArray<string> };

export type OpenProblemLog = (input: { readonly startedAt: string; readonly dryRun: boolean }) => ProblemLog;

type Seen = { readonly skipped: WeakSet<ReportEntry>; readonly failed: WeakSet<ReportEntry>; readonly gaveUp: WeakSet<ReportEntry> };

// A source hands over all it reported so far at each save: only what is new since is made into lines.
const newSince = (seen: Seen, notes: ReportNotes): ReportNotes => ({
  ...notes,
  skipped: notes.skipped.filter((entry) => !seen.skipped.has(entry)),
  failed: notes.failed.filter((entry) => !seen.failed.has(entry)),
  gaveUp: notes.gaveUp?.filter((entry) => !seen.gaveUp.has(entry)),
});

const remember = (seen: Seen, notes: ReportNotes): void => {
  for (const entry of notes.skipped) seen.skipped.add(entry);
  for (const entry of notes.failed) seen.failed.add(entry);
  for (const entry of notes.gaveUp ?? []) seen.gaveUp.add(entry);
};

export const createOpenProblemLog =
  (deps: ProblemLogDeps): OpenProblemLog =>
  ({ startedAt, dryRun }) => {
    const path = `${deps.kbRoot}/${RUNS_FOLDER}/${runFolderName(startedAt)}/${PROBLEM_FILE}`;
    const written = new Set<string>();
    const seen: Seen = { skipped: new WeakSet(), failed: new WeakSet(), gaveUp: new WeakSet() };
    return {
      record: async (source) => {
        const notes = newSince(seen, source.notes);
        const lines = dryRun ? [] : problemLines(startedAt, [{ ...source, notes }]).filter((line) => !written.has(line));
        const appended = lines.length === 0 ? ok(undefined) : await deps.appendText(path, lines.map((line) => `${line}\n`).join(''));
        if (!appended.ok) return err({ step: 'recordProblems', cause: appended.error.kind, message: appended.error.message });
        remember(seen, notes);
        for (const line of lines) written.add(line);
        return ok(undefined);
      },
      lines: () => [...written],
    };
  };
