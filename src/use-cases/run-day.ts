export type RunDay = { readonly start: () => string; readonly today: () => string };

// The day of a run is the day on which it started, also when it works past midnight. So the prune at its end counts from the
// same day as the syncs before it did, and what they put under the archive is never too old for it.
export const createRunDay = (now: () => string): RunDay => {
  let started: string | undefined;
  return {
    start: () => {
      started = now();
      return started;
    },
    today: () => started ?? now(),
  };
};
