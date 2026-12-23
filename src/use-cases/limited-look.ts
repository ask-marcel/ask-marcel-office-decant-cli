import type { Result } from '../domain/result.ts';
import type { OpenSourcesError } from './ports/open-sources-reader.ts';
import type { Wait } from './ports/wait.ts';

// A run ends only after its look, so a look has an end too, however many groups a person has.
export const LOOK_LIMIT_MS = 3 * 60_000;

// Each question is asked again three times before it counts as failed, so this many in a row is Microsoft not answering.
const FAILURES_IN_A_ROW = 3;

// Nothing for a question that the end of the look left without an answer.
export type Ask = <T>(question: () => Promise<Result<T, OpenSourcesError>>) => Promise<Result<T, OpenSourcesError> | undefined>;

export type LimitedLook = { readonly ask: Ask; readonly isWhole: () => boolean };

export const createLimitedLook = (wait: Wait): LimitedLook => {
  const end = Promise.withResolvers<undefined>();
  let failures = 0;
  let isWhole = true;
  const stop = (): void => {
    isWhole = false;
    end.resolve(undefined);
  };
  void wait(LOOK_LIMIT_MS).then(stop);
  return {
    isWhole: () => isWhole,
    ask: async (question) => {
      if (!isWhole) return undefined;
      const answer = await Promise.race([question(), end.promise]);
      if (answer === undefined) return undefined;
      // A refusal is an answer: Microsoft works, and says no for this one.
      failures = answer.ok || answer.error.kind === 'permanent' ? 0 : failures + 1;
      if (failures === FAILURES_IN_A_ROW) stop();
      return answer;
    },
  };
};
