import type { WithoutWaits } from './ports/without-waits.ts';

// The one try a day of an item out of tries. `busy` tells whether the answer says that Microsoft is busy
// or does not answer, or nothing when it cannot tell. Nothing comes back for an item that was not asked
// for: it stays as it was, and the next run asks for it. `patient` keeps the waits, for a read of many
// pages, which one busy page would end. `startAgain` starts the count again, for the next part
// of a source whose parts follow each other in a fixed order.
export type LastTries = (<T>(work: () => Promise<T>, busy: (answer: T) => boolean | undefined, patient?: boolean) => Promise<T | undefined>) & {
  readonly startAgain?: () => void;
};

// The tries of a run. `fromZero` gives the same sync, with its count started again each time it begins.
export type RunLastTries = LastTries & { readonly fromZero: <I, R>(sync: (input: I) => Promise<R>) => (input: I) => Promise<R> };

// How many busy answers in a row end these tries for the source. A copy can hold thousands of such items,
// and each one asked for in vain holds the run and loads a service that is busy already.
const BUSY_IN_A_ROW = 3;

// One for the run, whose sources follow each other. Each source counts for itself: a few items that
// Microsoft refuses every day would else keep the items of every later source from being asked for.
export const createLastTries = (withoutWaits: WithoutWaits): RunLastTries => {
  let inARow = 0;
  const lastTries: LastTries = async (work, busy, patient = false) => {
    if (inARow >= BUSY_IN_A_ROW) return undefined;
    const answer = await (patient ? work() : withoutWaits(work));
    const refused = busy(answer);
    if (refused !== undefined) inARow = refused ? inARow + 1 : 0;
    return answer;
  };
  const startAgain = (): void => {
    inARow = 0;
  };
  return Object.assign(lastTries, {
    startAgain,
    fromZero:
      <I, R>(sync: (input: I) => Promise<R>) =>
      async (input: I): Promise<R> => {
        startAgain();
        return sync(input);
      },
  });
};

// The tries of a source that was given none to share: each item is asked for.
const everyTry: LastTries = async (work) => work();

// The work of one item, as its last try when it is out of tries and as any other work when it is not.
export const tried = async <T>(
  lastTries: LastTries | undefined,
  isLast: boolean,
  work: () => Promise<T>,
  busy: (answer: T) => boolean | undefined,
  patient = false
): Promise<T | undefined> => (isLast ? (lastTries ?? everyTry)(work, busy, patient) : work());
