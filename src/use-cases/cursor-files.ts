import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { restartOf } from '../domain/source-states.ts';
import type { Restart } from '../domain/source-states.ts';
import { cursorFor, mergeCursor, namesIn, namesKept, serializeCursor, splitCursor } from '../domain/state-cursor.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { STATE_FILE_NAME } from './state-file.ts';
import type { Files, FilesError } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';

export const CURSOR_FILE_NAME = '.sync-cursor.json';

const isState = (path: string): boolean => path.endsWith(`/${STATE_FILE_NAME}`);

const cursorPathOf = (statePath: string): string => `${statePath.slice(0, -STATE_FILE_NAME.length)}${CURSOR_FILE_NAME}`;

const asText = (value: unknown): string => `${JSON.stringify(value, undefined, 2)}\n`;

// Every sync saves its state whole, run time and delta cursors in it, and reads it back whole. Put
// between the syncs and the disk, this keeps those two in a file beside the state, so the state
// changes only when the source does. No sync needs to know: each still reads what it saved.
export const withCursorFiles = (files: Files, logger?: Logger): Files => ({
  ...files,
  readText: async (path) => {
    const text = await files.readText(path);
    if (!text.ok || !isState(path)) return text;
    const state = parseJson(text.value);
    const saved = await files.readText(cursorPathOf(path));
    // One that is there and that the disk refuses is not one that is missing: the source would be read whole for nothing.
    if (!saved.ok && saved.error.kind !== 'not-found') return saved;
    const cursor = saved.ok ? cursorFor(text.value, saved.value) : undefined;
    return state.ok && cursor !== undefined ? ok(asText(mergeCursor(state.value, cursor))) : text;
  },
  // The state first: a cursor saved beside a state that failed to save would read on past what the
  // state holds. A cursor that fails to save is no reason to stop the source: the one left on disk
  // belongs to the state before, so the next run finds it no match and reads the source whole once.
  writeText: async (path, content) => {
    const parsed = isState(path) ? parseJson(content) : undefined;
    if (parsed === undefined || !parsed.ok) return files.writeText(path, content);
    const split = splitCursor(parsed.value);
    const stateText = asText(split.state);
    const written = await files.writeText(path, stateText);
    if (!written.ok) return written;
    const cursor = await files.writeText(cursorPathOf(path), serializeCursor(stateText, split.cursor, namesIn(split.state)));
    if (!cursor.ok) logger?.warn('cursor.unsaved', { path: cursor.error.path, cause: cursor.error.kind });
    return written;
  },
});

// Where a source starts again whose state is damaged, by what the state still says, or by what is kept beside it. Not known
// while the disk refuses that file.
export const restartAt = async (files: Pick<Files, 'readText'>, kbRoot: string, folder: string, state: string): Promise<Result<Restart | undefined, FilesError>> => {
  const said = restartOf(folder, state);
  if (said !== undefined) return ok(said);
  const beside = await files.readText(`${kbRoot}/${folder}/${CURSOR_FILE_NAME}`);
  if (!beside.ok) return beside.error.kind === 'not-found' ? ok(undefined) : beside;
  return ok(restartOf(folder, namesKept(beside.value)));
};
