// Does its work with each call to the source made one time: a refused call is not tried again after a
// wait. An adapter that has no waits only does the work.
export type WithoutWaits = <T>(work: () => Promise<T>) => Promise<T>;
