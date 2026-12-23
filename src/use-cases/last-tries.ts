import type { WithoutWaits } from './ports/without-waits.ts';

// The one try a day of an item out of tries. `busy` tells whether the answer says that Microsoft is busy
// or does not answer, or nothing when it cannot tell. Nothing comes back for an item that was not asked
// for: it stays as it was, and the next run asks for it. `patient` keeps the waits, for a read of many
// pages, which one busy page would end.
export type LastTries = <T>(work: () => Promise<T>, busy: (answer: T) => boolean | undefined, patient?: boolean) => Promise<T | undefined>;

// How many busy answers in a row end these tries for the run. A copy can hold thousands of such items,
// and each one asked for in vain holds the run and loads a service that is busy already.
const BUSY_IN_A_ROW = 3;

// One for the run, over every source, since all of them ask the same service.
export const createLastTries = (withoutWaits: WithoutWaits): LastTries => {
  let inARow = 0;
  return async (work, busy, patient = false) => {
    if (inARow >= BUSY_IN_A_ROW) return undefined;
    const answer = await (patient ? work() : withoutWaits(work));
    const refused = busy(answer);
    if (refused !== undefined) inARow = refused ? inARow + 1 : 0;
    return answer;
  };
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
