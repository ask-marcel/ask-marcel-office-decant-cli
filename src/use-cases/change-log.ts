import { CHANGE_FILE, RUNS_FOLDER, changeLine, expiredRunFolders, runFolderName } from '../domain/change-row.ts';
import { err, ok } from '../domain/result.ts';
import type { AppendText, Files, RemoveFolder } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import type { RecordChanges } from './ports/record-changes.ts';

export type ChangeLogDeps = {
  readonly appendText: AppendText;
  readonly files: Pick<Files, 'listDirectoryNames'>;
  readonly removeFolder: RemoveFolder;
  readonly logger: Logger;
  readonly kbRoot: string;
};

// The change file of one run: rows added as the sources write, then closed at the end of the run.
// `close` answers with the path of the file when a row went in it, and deletes the run folders
// started more than `keepDays` days before this run.
export type ChangeLog = {
  readonly record: RecordChanges;
  readonly close: (keepDays: number) => Promise<string | undefined>;
};

// `startedAt` names the folder and fills the `run` field of each row. A dry run writes and deletes
// nothing.
export type OpenChangeLog = (input: { readonly startedAt: string; readonly dryRun: boolean }) => ChangeLog;

// A folder that will not go is logged and tried again by the next run.
const removeExpired = async (deps: ChangeLogDeps, startedAt: string, keepDays: number): Promise<void> => {
  const root = `${deps.kbRoot}/${RUNS_FOLDER}`;
  const names = await deps.files.listDirectoryNames(root);
  if (!names.ok) return;
  for (const name of expiredRunFolders(names.value, startedAt, keepDays)) {
    const removed = await deps.removeFolder(`${root}/${name}`);
    if (!removed.ok) deps.logger.warn('runs.unremoved', { run: name, cause: removed.error.kind });
  }
};

export const createOpenChangeLog =
  (deps: ChangeLogDeps): OpenChangeLog =>
  ({ startedAt, dryRun }) => {
    const path = `${deps.kbRoot}/${RUNS_FOLDER}/${runFolderName(startedAt)}/${CHANGE_FILE}`;
    let written = false;
    return {
      // One append for each call, so the rows of one item land together.
      record: async (changes) => {
        if (dryRun || changes.length === 0) return ok(undefined);
        const appended = await deps.appendText(path, changes.map((change) => `${changeLine(startedAt, change)}\n`).join(''));
        if (!appended.ok) return err({ step: 'recordChanges', cause: appended.error.kind, message: appended.error.message });
        written = true;
        return ok(undefined);
      },
      close: async (keepDays) => {
        if (dryRun) return undefined;
        await removeExpired(deps, startedAt, keepDays);
        return written ? path : undefined;
      },
    };
  };
