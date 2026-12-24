// An answer asked for one time and given to everybody after that, when `keeps` says that it is one to keep. The
// answer is kept, and never the call: a call of a source that stopped does not come back, and the next source
// would wait for it for ever.
export const remembered = <T>(ask: () => Promise<T>, keeps: (answer: T) => boolean = () => true): (() => Promise<T>) => {
  let kept: { readonly answer: T } | undefined;
  return async () => {
    if (kept !== undefined) return kept.answer;
    const answer = await ask();
    if (kept === undefined && keeps(answer)) kept = { answer };
    return kept?.answer ?? answer;
  };
};
