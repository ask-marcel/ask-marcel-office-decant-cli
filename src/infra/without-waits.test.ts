import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { createMarcelCall } from './drive-reader-marcel.ts';
import type { MarcelCommand } from './drive-reader-marcel.ts';
import { withoutWaits } from './without-waits.ts';

describe('work done without waits', () => {
  it('asks one time for each refused call, while the work beside it keeps its waits', async () => {
    let asked = 0;
    const waits: number[] = [];
    const busy: MarcelCommand = {
      execute: async () => {
        asked += 1;
        return err({ type: 'api_error', status: 429, message: 'TooManyRequests' });
      },
    };
    const sleep = async (ms: number): Promise<void> => {
      waits.push(ms);
    };
    const call = createMarcelCall({ graph: {}, fs: {}, commands: { 'list-planner-plans': busy }, sleep });

    const [hurried, patient] = await Promise.all([withoutWaits(async () => call('list-planner-plans', {})), call('list-planner-plans', {})]);

    expect([hurried.ok, patient.ok]).toEqual([false, false]);
    expect(waits).toHaveLength(3);
    expect(asked).toBe(5);
  });
});
