// A clock that goes on by ten milliseconds at each look, so that each save of a record counts as slow and the next one waits.
export const createSlowClock = (): (() => number) => {
  let time = 0;
  return () => {
    time += 10;
    return time;
  };
};
