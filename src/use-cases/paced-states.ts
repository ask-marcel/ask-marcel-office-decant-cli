import type { Result } from '../domain/result.ts';
import { ok } from '../domain/result.ts';
import { STATE_FILE_NAME } from './list-synced-sources.ts';
import type { Files, FilesError } from './ports/files.ts';

// How much longer than one save took the next one waits, so that saving takes a tenth of the time at most.
const REST = 10;

// A save under this many milliseconds costs nothing worth waiting for.
const CHEAP_MS = 5;

// Saves a state whose text is made only when it lands: making the text of a large one takes long too.
export type SaveState = (path: string, text: () => string) => Promise<Result<void, FilesError>>;

// How a sync saves its state: paced when the run hands that over, else written each time.
export type SavesState = { readonly files: Files; readonly saveState?: SaveState };

export const saveStateWith = async ({ files, saveState }: SavesState, path: string, text: () => string): Promise<Result<void, FilesError>> =>
  saveState === undefined ? files.writeText(path, text()) : saveState(path, text);

export type PacedStates = {
  readonly files: Files;
  readonly save: SaveState;
  // Does the work with its saves paced, then saves what still waits, and hands back why that failed.
  readonly during: <T>(work: () => Promise<T>) => Promise<{ readonly done: T; readonly saved: Result<void, FilesError> }>;
};

// Every sync saves its whole state after each item, so that a run that stops keeps what it did. A state
// grows with the source: with thousands of chats one save takes seconds, and the saves took longer than
// the reads. Put between the syncs and the disk, this holds a save back while the one before it is still
// recent for its cost. Only the last text of a state counts, so nothing is lost but the work of the last
// moments when the run is killed, and the next run does that again. `now` never goes back.
export const createPacedStates = (files: Files, now: () => number): PacedStates => {
  const held = new Map<string, () => string>();
  const rests = new Map<string, number>();
  let sources = 0;

  const write = async (path: string, text: () => string): Promise<Result<void, FilesError>> => {
    held.delete(path);
    const from = now();
    const written = await files.writeText(path, text());
    const cost = now() - from;
    rests.set(path, cost < CHEAP_MS ? 0 : now() + cost * REST);
    return written;
  };

  const flush = async (paths: ReadonlyArray<string>): Promise<Result<void, FilesError>> => {
    let saved: Result<void, FilesError> = ok(undefined);
    for (const path of paths) {
      const text = held.get(path);
      const written = text === undefined ? saved : await write(path, text);
      if (!written.ok) saved = written;
    }
    return saved;
  };

  const save: SaveState = async (path, text) => {
    const resting = sources > 0 && now() < (rests.get(path) ?? 0);
    if (!resting) return write(path, text);
    held.set(path, text);
    return ok(undefined);
  };

  return {
    save,
    files: {
      ...files,
      readText: async (path) => {
        const saved = await flush([path]);
        return saved.ok ? files.readText(path) : saved;
      },
      writeText: async (path, content) => (path.endsWith(`/${STATE_FILE_NAME}`) ? save(path, () => content) : files.writeText(path, content)),
    },
    during: async (work) => {
      sources += 1;
      let saved: Result<void, FilesError> = ok(undefined);
      const done = await work().finally(async () => {
        saved = await flush([...held.keys()]);
        sources -= 1;
      });
      return { done, saved };
    },
  };
};
