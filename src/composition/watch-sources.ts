import type { Result } from '../domain/result.ts';
import { err } from '../domain/result.ts';
import type { SourceKind } from '../domain/sync-state.ts';
import type { SourceWaits } from '../infra/source-waits.ts';
import type { PacedStates } from '../use-cases/paced-states.ts';
import { peekAt } from '../use-cases/peek-at.ts';
import type { Files } from '../use-cases/ports/files.ts';
import type { StepError } from '../use-cases/ports/step-error.ts';
import type { Config } from './config.ts';

type Sync<I, R> = (input: I) => Promise<Result<R, StepError>>;

const MINUTE_MS = 60_000;

// How long a source goes on with no good answer. A person can take many minutes to sign in, and no call answers
// while the browser waits for them; and one download may take longer when the environment gives it more time.
export const silenceFor = ({ interactive, downloadTimeoutMs }: Pick<Config, 'interactive' | 'downloadTimeoutMs'>): number =>
  Math.max((interactive ? 20 : 10) * MINUTE_MS, (downloadTimeoutMs ?? 0) + MINUTE_MS);

// The files as a source uses them: once it has stopped, each change it would still make never begins. A read
// shows that it works.
export const whileRunning = (files: Files, { here, onDisk }: Pick<SourceWaits, 'here' | 'onDisk'>): Files => ({
  readText: async (path) => here(async () => files.readText(path)),
  peekText: async (path) => here(async () => peekAt(files, path)),
  carry: (to, from) => files.carry?.(to, from),
  readBytes: async (path) => here(async () => files.readBytes(path)),
  listDirectoryNames: async (path) => here(async () => files.listDirectoryNames(path)),
  exists: async (path) => here(async () => files.exists(path)),
  writeText: async (path, content) => onDisk(async () => files.writeText(path, content)),
  writeBytes: async (path, bytes) => onDisk(async () => files.writeBytes(path, bytes)),
  move: async (from, to) => onDisk(async () => files.move(from, to)),
});

export type WatchSourcesDeps = {
  readonly waits: Pick<SourceWaits, 'source'>;
  readonly states: Pick<PacedStates, 'during'>;
  readonly started: (kind: SourceKind) => void;
  // Saves what the source leaves for the next run, also when it had to stop.
  readonly ended?: () => Promise<void>;
  // The bar of a source that stopped goes, since the source itself does nothing more.
  readonly stopped: () => void;
};

const TOO_LONG = 'Microsoft was busy or did not answer for too long, so this source stopped here. What is saved stays, and the next run goes on from there';

// The same sync, said when it starts, with a limit for its waits and with its saves paced. One that had
// to stop is a source that failed: the run names it and goes on with the next one.
export const createWatchSources =
  (deps: WatchSourcesDeps) =>
  <I, R>(kind: SourceKind, sync: Sync<I, R>): Sync<I, R> =>
  async (input) => {
    deps.started(kind);
    const work = async (): ReturnType<typeof sync> => sync(input);
    const { done, saved } = await deps.states.during(async () => deps.waits.source(kind, work));
    await deps.ended?.();
    if (done === undefined) {
      deps.stopped();
      return err({ step: 'waits', cause: 'throttled', message: TOO_LONG });
    }
    return done.ok && !saved.ok ? err({ step: 'saveState', cause: saved.error.kind, message: saved.error.message }) : done;
  };
