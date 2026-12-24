import { AsyncLocalStorage } from 'node:async_hooks';
import type { SourceKind } from '../domain/sync-state.ts';

// The longest wait that is made for a busy Microsoft: five minutes, and the moment that a retry adds so that
// calls refused together do not come back together.
const LONGEST_WAIT_MS = 5 * 60_000 + 1_000;

// How often Microsoft may ask a source for a longer wait before the source stops. One document that asks for it
// is named as failed and does not hold the others.
const TOO_LONG_WAITS = 3;

// How long the next sources go on without one good answer, once a source got none at all.
const SHORT_SILENCE_MS = 2 * 60_000;

// How long a source may stand with no call, no wait and no file on its way. It then waits for something that
// never comes. Work in memory shows nothing either, so this is far more than any of it takes.
const STANDS_STILL_MS = 60 * 60_000;

const LOOK_EVERY_MS = 5_000;

// A wait worth a line: the shorter ones pass before anybody asks why nothing moves.
const SAID_FROM_MS = 10_000;

// A source that works says so this often.
const ALIVE_EVERY_MS = 5 * 60_000;

export type SourceWaitsDeps = {
  // Milliseconds from any fixed moment, on a clock that never goes back.
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  // Calls back again and again until it is told to stop.
  readonly every: (ms: number, look: () => void) => () => void;
  // Without one good answer for this long, a source stops.
  readonly silenceMs: number;
  readonly say: {
    readonly wait: (kind: SourceKind | undefined, ms: number) => void;
    // The first wait of a source that is too long to make.
    readonly refused: (kind: SourceKind | undefined, ms: number) => void;
    readonly alive: (kind: SourceKind) => void;
    readonly stop: (kind: SourceKind) => void;
  };
};

// What a call to Microsoft, and work on this computer, ask of the source they are made for.
export type Waits = {
  readonly now: () => number;
  // Makes the call. An answer, a refusal too, shows that Microsoft is there; `isAnswer` tells it from a
  // busy service, a lapsed token or no answer.
  readonly asked: <T>(ask: () => Promise<T>, isAnswer: (given: T) => boolean) => Promise<T>;
  // Waits, or says at once that the wait is too long to make.
  readonly pause: (ms: number) => Promise<boolean>;
  // Does work that asks Microsoft nothing: converts a file, or reads the disk. It is no silence.
  readonly here: <T>(work: () => Promise<T>) => Promise<T>;
};

export type SourceWaits = Waits & {
  // Changes the disk. A source that stops waits for a change that has begun, and begins no other.
  readonly onDisk: <T>(change: () => Promise<T>) => Promise<T>;
  // Does the work of one source. Nothing comes back when it had to stop: Microsoft is too busy, or silent.
  readonly source: <T>(kind: SourceKind, work: () => Promise<T>) => Promise<T | undefined>;
  // Does work that reads what sources there are, which never stops.
  readonly between: <T>(work: () => Promise<T>) => Promise<T>;
};

type Silence = { readonly during: <T>(work: () => Promise<T>) => Promise<T>; readonly read: () => number; readonly end: () => void };

// How long at least one call or wait was going on since the last good answer. Four that go on together for a
// minute are one minute, and the time between them is work on this computer.
const createSilence = (now: () => number): Silence => {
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
    end: () => {
      sum = 0;
      since = now();
    },
  };
};

type Running = {
  readonly kind: SourceKind | undefined;
  readonly silence: Silence;
  readonly changes: Set<Promise<unknown>>;
  // How much of its work is open now, and when the last of it ended.
  open: number;
  moved: number;
  answered: boolean;
  tooLong: number;
  stopped: boolean;
  readonly stop: () => void;
};

const NEVER = new Promise<never>(() => {});

export const createSourceWaits = (deps: SourceWaitsDeps): SourceWaits => {
  const { now } = deps;
  const running = (kind: SourceKind | undefined, stop: () => void): Running => ({
    kind,
    silence: createSilence(now),
    changes: new Set(),
    open: 0,
    moved: now(),
    answered: false,
    tooLong: 0,
    stopped: false,
    stop,
  });
  const store = new AsyncLocalStorage<Running>();
  const outside = running(undefined, () => {});
  const current = (): Running => store.getStore() ?? outside;
  let nobodyAnswers = false;

  // A stopped source goes on nowhere: what it does never comes back, so it writes nothing more, counts no try
  // against the items it did not reach, and its state stays as the last save left it.
  const goingOn = async <T>(of: Running, work: () => Promise<T>): Promise<T> => {
    if (of.stopped) return NEVER;
    of.open += 1;
    const done = await work().finally(() => {
      of.open -= 1;
      of.moved = now();
    });
    return of.stopped ? NEVER : done;
  };

  const heard = (of: Running): void => {
    nobodyAnswers = false;
    of.answered = true;
    of.silence.end();
  };

  const refuse = (of: Running, ms: number): void => {
    if (of.tooLong === 0 && of !== outside) deps.say.refused(of.kind, ms);
    of.tooLong += 1;
    if (of.tooLong >= TOO_LONG_WAITS) of.stop();
  };

  const standsStill = (of: Running): boolean => of.open === 0 && now() - of.moved >= STANDS_STILL_MS;

  // Looks at a source again and again: it stops after too long a silence, and else says now and then that it works.
  const watched = (of: Running, kind: SourceKind): (() => void) => {
    let told = now();
    return deps.every(LOOK_EVERY_MS, () => {
      const limit = nobodyAnswers ? Math.min(SHORT_SILENCE_MS, deps.silenceMs) : deps.silenceMs;
      if (of.silence.read() >= limit || standsStill(of)) return of.stop();
      if (now() - told < ALIVE_EVERY_MS) return;
      told = now();
      deps.say.alive(kind);
    });
  };

  return {
    now,
    asked: async (ask, isAnswer) => {
      const of = current();
      return goingOn(of, async () =>
        of.silence.during(async () => {
          const given = await ask();
          if (isAnswer(given)) heard(of);
          return given;
        })
      );
    },
    pause: async (ms) => {
      const of = current();
      if (ms > LONGEST_WAIT_MS) {
        refuse(of, ms);
        return goingOn(of, async () => false);
      }
      if (ms >= SAID_FROM_MS && of !== outside) deps.say.wait(of.kind, ms);
      return goingOn(of, async () => {
        await of.silence.during(async () => deps.sleep(ms));
        return true;
      });
    },
    here: async (work) => goingOn(current(), work),
    onDisk: async (change) => {
      const of = current();
      return goingOn(of, async () => {
        const changing = change();
        of.changes.add(changing);
        const done = await changing;
        of.changes.delete(changing);
        return done;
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
        nobodyAnswers = !of.answered;
        deps.say.stop(kind);
        end();
      });
      const letBe = watched(of, kind);
      try {
        const done = await Promise.race([store.run(of, work), ended]);
        if (of.stopped) await Promise.allSettled(of.changes);
        return done;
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
