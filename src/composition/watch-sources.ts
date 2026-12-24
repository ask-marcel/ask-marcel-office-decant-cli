import type { Result } from '../domain/result.ts';
import { err } from '../domain/result.ts';
import type { SourceKind } from '../domain/sync-state.ts';
import type { SourceWaits } from '../infra/source-waits.ts';
import type { PacedStates } from '../use-cases/paced-states.ts';
import type { StepError } from '../use-cases/ports/step-error.ts';

type Sync<I, R> = (input: I) => Promise<Result<R, StepError>>;

export type WatchSourcesDeps = {
  readonly waits: Pick<SourceWaits, 'source'>;
  readonly states: Pick<PacedStates, 'during'>;
  readonly started: (kind: SourceKind) => void;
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
    if (done === undefined) {
      deps.stopped();
      return err({ step: 'waits', cause: 'throttled', message: TOO_LONG });
    }
    return done.ok && !saved.ok ? err({ step: 'saveState', cause: saved.error.kind, message: saved.error.message }) : done;
  };
