// Works through a queue with a fixed number of places: a place that comes free takes the next item at
// once, where a batch would wait for its slowest item before starting any other. One thread of forty
// attachments then holds one place, and not the three beside it.
//
// `landed` is handed each result as its item ends, one at a time and in the order they end, so it can
// fold the result into the state and save it without two saves crossing. Answering `false` stops the
// queue: nothing more starts, and what is in progress still ends but does not land. One that landed
// after it could save a state that steps over the item that did not. The next run does them all again.
export type Landed<T, R> = (item: T, result: R) => Promise<boolean>;

export const inPool = async <T, R>(items: ReadonlyArray<T>, places: number, work: (item: T) => Promise<R>, landed: Landed<T, R>): Promise<void> => {
  let next = 0;
  let open = true;
  let landing: Promise<void> = Promise.resolve();
  const land = async (item: T, result: R): Promise<void> => {
    if (open && !(await landed(item, result))) open = false;
  };
  const place = async (): Promise<void> => {
    while (open && next < items.length) {
      const item = items[next] as T;
      next += 1;
      const result = await work(item);
      landing = landing.then(() => land(item, result));
      await landing;
    }
  };
  await Promise.all(Array.from({ length: places }, place));
};

// Hands `landed` the results in the order of the queue, whatever order they end in: a result waits
// until every item before it has landed. For a source whose state says how far it got, where a
// later item recorded before an earlier one would step over it.
export const inOrder = <T, R>(items: ReadonlyArray<T>, landed: Landed<T, R>): Landed<T, R> => {
  const ended = new Map<T, R>();
  let at = 0;
  return async (item, result) => {
    ended.set(item, result);
    while (at < items.length && ended.has(items[at] as T)) {
      const next = items[at] as T;
      at += 1;
      if (!(await landed(next, ended.get(next) as R))) return false;
    }
    return true;
  };
};
