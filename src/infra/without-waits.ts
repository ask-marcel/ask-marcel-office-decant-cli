import { AsyncLocalStorage } from 'node:async_hooks';
import type { WithoutWaits } from '../use-cases/ports/without-waits.ts';

// Follows the work through each call it makes, so an item asked for without waits does not take the
// waits from the items beside it.
const hurried = new AsyncLocalStorage<true>();

export const withoutWaits: WithoutWaits = async (work) => hurried.run(true, work);

export const isWithoutWaits = (): boolean => hurried.getStore() === true;
