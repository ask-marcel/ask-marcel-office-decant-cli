import { AsyncLocalStorage } from 'node:async_hooks';
import type { SourceKind } from '../domain/sync-state.ts';

// How long the calls of one source may wait in all for a busy Microsoft: this long, and a quarter of the
// time the source has run, so that a first copy of many hours is not cut short by a service that slows it.
const WAITS_MS = 5 * 60_000;
const SHARE_OF_RUN = 1 / 4;

// How many answers in a row may say that Microsoft is busy once no wait is left. A document that fails each
// time says so too, so the answers beside it are a reason to go on.
const BUSY_IN_A_ROW = 10;

// How often Microsoft may ask for a wait longer than all of them together. No document asks for that, only
// a service that wants to be left alone, so the answers beside it count for nothing.
const TOO_LONG_WAITS = 10;

const LOOK_EVERY_MS = 5_000;

// A wait worth a line: the shorter ones pass before anybody asks why nothing moves.
const SAID_FROM_MS = 10_000;

export type SourceWaitsDeps = {
  // Milliseconds from any fixed moment, on a clock that never goes back.
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  // Calls back again and again until it is told to stop.
  readonly every: (ms: number, look: () => void) => () => void;
  // Without one answer for this long, a source stops.
  readonly silenceMs: number;
  readonly say: {
    readonly wait: (kind: SourceKind | undefined, ms: number) => void;
    // The first wait of a source that is not made.
    readonly refused: (kind: SourceKind | undefined, ms: number) => void;
    readonly stop: (kind: SourceKind) => void;
  };
};

// What a call to Microsoft asks of the source it is made for.
export type Waits = {
  readonly now: () => number;
  // Makes the call. An answer, a refusal too, shows that Microsoft is there; `isAnswer` tells it from a
  // busy service, a lapsed token or no answer.
  readonly asked: <T>(ask: () => Promise<T>, isAnswer: (given: T) => boolean) => Promise<T>;
  // Waits, or says at once that no time is left for it.
  readonly pause: (ms: number) => Promise<boolean>;
};

export type SourceWaits = Waits & {
  // Does the work of one source. Nothing comes back when it had to stop: Microsoft is too busy, or silent.
  readonly source: <T>(kind: SourceKind, work: () => Promise<T>) => Promise<T | undefined>;
  // Does work that reads what sources there are, which has its waits counted and never stops.
  readonly between: <T>(work: () => Promise<T>) => Promise<T>;
};

type Meter = { readonly during: <T>(work: () => Promise<T>) => Promise<T>; readonly read: () => number; readonly reset: () => void };

// How long at least one work was going on: four calls that wait together for a minute are one minute.
const createMeter = (now: () => number): Meter => {
  let going = 0;
  let since = 0;
  let sum = 0;
  return {
    during: async (work) => {
      if (going === 0) since = now();
      going += 1;
      try {
        return await work();
      } finally {
        going -= 1;
        if (going === 0) sum += now() - since;
      }
    },
    read: () => sum + (going === 0 ? 0 : now() - since),
    reset: () => {
      sum = 0;
      since = now();
    },
  };
};

type Running = {
  readonly kind: SourceKind | undefined;
  readonly from: number;
  readonly waited: Meter;
  readonly silent: Meter;
  busyInARow: number;
  tooLong: number;
  refused: boolean;
  stopped: boolean;
  readonly stop: () => void;
};

const NEVER = new Promise<never>(() => {});

export const createSourceWaits = (deps: SourceWaitsDeps): SourceWaits => {
  const { now } = deps;
  const running = (kind: SourceKind | undefined, stop: () => void): Running => ({
    kind,
    from: now(),
    waited: createMeter(now),
    silent: createMeter(now),
    busyInARow: 0,
    tooLong: 0,
    refused: false,
    stopped: false,
    stop,
  });
  const store = new AsyncLocalStorage<Running>();
  const outside = running(undefined, () => {});

  // A stopped source goes on nowhere: its calls never come back, so it writes nothing more, counts no try
  // against the items it did not reach, and its state stays as the last save left it.
  const goingOn = async <T>(of: Running, work: () => Promise<T>): Promise<T> => {
    if (of.stopped) return NEVER;
    const done = await of.silent.during(work);
    return of.stopped ? NEVER : done;
  };

  const refuse = (of: Running, ms: number): void => {
    if (!of.refused && of !== outside) deps.say.refused(of.kind, ms);
    of.refused = true;
    if (ms > WAITS_MS) of.tooLong += 1;
    if (of.busyInARow >= BUSY_IN_A_ROW || of.tooLong >= TOO_LONG_WAITS) of.stop();
  };

  return {
    now,
    asked: async (ask, isAnswer) => {
      const of = store.getStore() ?? outside;
      return goingOn(of, async () => {
        const given = await ask();
        of.busyInARow = isAnswer(given) ? 0 : of.busyInARow + 1;
        if (of.busyInARow === 0) of.silent.reset();
        return given;
      });
    },
    pause: async (ms) => {
      const of = store.getStore() ?? outside;
      const left = WAITS_MS + (now() - of.from) * SHARE_OF_RUN - of.waited.read();
      if (ms > Math.min(left, WAITS_MS)) {
        refuse(of, ms);
        return goingOn(of, async () => false);
      }
      if (ms >= SAID_FROM_MS && of !== outside) deps.say.wait(of.kind, ms);
      return goingOn(of, async () => {
        await of.waited.during(async () => deps.sleep(ms));
        return true;
      });
    },
    source: async (kind, work) => {
      let end = (): void => {};
      const ended = new Promise<undefined>((resolve) => {
        end = () => resolve(undefined);
      });
      const of = running(kind, () => {
        if (of.stopped) return;
        of.stopped = true;
        deps.say.stop(kind);
        end();
      });
      const letBe = deps.every(LOOK_EVERY_MS, () => {
        if (of.silent.read() >= deps.silenceMs) of.stop();
      });
      try {
        return await Promise.race([store.run(of, work), ended]);
      } finally {
        letBe();
      }
    },
    between: async (work) =>
      store.run(
        running(undefined, () => {}),
        work
      ),
  };
};
