import { RUNS_FOLDER, runFolderName } from '../domain/change-row.ts';
import { PROBLEM_FILE, problemLines } from '../domain/problem-row.ts';
import type { ProblemSource } from '../domain/problem-row.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';

export type WriteProblemFileDeps = {
  readonly files: Pick<Files, 'writeText'>;
  readonly logger: Logger;
  readonly kbRoot: string;
};

// `startedAt` names the folder, the folder of the change file of the same run, so the same
// `--keep-runs` cleanup removes it. `ran` is what the sources reported, also of a run that stopped.
// `recorded` is the rows the sources wrote while they ran, on disk already.
export type WriteProblemFileInput = {
  readonly startedAt: string;
  readonly dryRun: boolean;
  readonly ran: ReadonlyArray<ProblemSource>;
  readonly recorded?: ReadonlyArray<string>;
};

// Answers with the path of the file, or nothing when it wrote none.
export type WriteProblemFile = (input: WriteProblemFileInput) => Promise<string | undefined>;

// What the file of a run has to hold: nothing for a run with no problem and for a dry run.
const linesOf = ({ startedAt, dryRun, ran, recorded = [] }: WriteProblemFileInput): ReadonlyArray<string> =>
  dryRun ? [] : [...new Set([...recorded, ...problemLines(startedAt, ran)])];

// Whether a run owes a problem file. One that owes it and got no path could not write it.
export const owesProblemFile = (input: WriteProblemFileInput): boolean => linesOf(input).length > 0;

// Ends the file: the rows that the sources wrote while they ran, then the ones that are not on disk yet,
// such as a source that could not be read at all. A run with no problem and a dry run write no file. A
// file that cannot be written is logged and answered with no path, and keeps the rows it had.
export const createWriteProblemFile =
  (deps: WriteProblemFileDeps): WriteProblemFile =>
  async (input) => {
    const lines = linesOf(input);
    if (lines.length === 0) return undefined;
    const path = `${deps.kbRoot}/${RUNS_FOLDER}/${runFolderName(input.startedAt)}/${PROBLEM_FILE}`;
    if (lines.length === input.recorded?.length) return path;
    const written = await deps.files.writeText(path, lines.map((line) => `${line}\n`).join(''));
    if (written.ok) return path;
    deps.logger.warn('problems.unwritten', { cause: written.error.kind });
    return undefined;
  };
