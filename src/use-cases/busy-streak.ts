import { isBusyKind } from '../domain/retry-policy.ts';
import type { MailReaderError } from './ports/mail-reader.ts';

// How many times in a row Microsoft may be busy before the rest of a list is not asked for: each such answer
// costs its waits, and what was not asked for is kept for the next run all the same.
export const REFUSED_IN_A_ROW = 3;

// `over` is the last busy answer once there were too many in a row. Any other answer starts the count again.
export type BusyStreak = { readonly over: () => MailReaderError | undefined; readonly heard: (error?: MailReaderError) => void };

export const createBusyStreak = (): BusyStreak => {
  let inARow: ReadonlyArray<MailReaderError> = [];
  return {
    over: () => inARow[REFUSED_IN_A_ROW - 1],
    heard: (error) => {
      inARow = error !== undefined && isBusyKind(error.kind) ? [...inARow, error] : [];
    },
  };
};
