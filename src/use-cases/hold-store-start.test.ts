import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createLockFileFake } from '../test-helpers/lock-file-fake.ts';
import { createHoldStore } from './hold-store.ts';

// After a restart of the computer, another program can have the process id of a run that was cut off.
const OWN = { pid: 4242, start: '2026-12-23T12:00:00.000Z' };
const LOCKED = '2026-12-23T09:00:00.000Z';
const lockWith = (process?: string, pid = 1234): string => `${JSON.stringify({ pid, started: LOCKED, command: 'update', process })}\n`;

type Answer = { readonly own?: string; readonly of?: string };

const runOn = async (text: string, answer: Answer, alive = true): Promise<{ readonly isDone: boolean; readonly during: string; readonly asked: ReadonlyArray<number> }> => {
  const lock = createLockFileFake({ text });
  const asked: number[] = [];
  const start = {
    own: async () => answer.own,
    of: async (pid: number) => {
      asked.push(pid);
      return answer.of;
    },
  };
  const hold = createHoldStore({ lock, alive: () => alive, start, pid: OWN.pid, clock: createClockFake('2026-12-23T12:00:01.000Z'), kbRoot: 'C:/kb' });
  const done = await hold('prune', async () => lock.text ?? '');
  return { isDone: done.ok, during: done.ok ? done.value : done.error.kind, asked };
};

describe('a lock whose process id another program has now', () => {
  it('is taken over, and the new lock keeps the start of its own process', async () => {
    const { isDone, during, asked } = await runOn(lockWith(LOCKED), { own: OWN.start, of: '2026-12-23T11:00:00.000Z' });

    expect(isDone).toBe(true);
    expect(JSON.parse(during)).toStrictEqual({ pid: OWN.pid, started: '2026-12-23T12:00:01.000Z', command: 'prune', process: OWN.start });
    expect(asked).toStrictEqual([1234]);
  });

  it('is taken over also when this run has that process id itself', async () => {
    expect((await runOn(lockWith(LOCKED, OWN.pid), { own: OWN.start, of: OWN.start })).isDone).toBe(true);
  });

  it('holds when the process is the one of the lock', async () => {
    expect((await runOn(lockWith(LOCKED), { own: OWN.start, of: LOCKED })).during).toBe('held');
  });

  it('holds when the system does not give the start of the process', async () => {
    expect((await runOn(lockWith(LOCKED), { own: OWN.start })).during).toBe('held');
  });

  it('holds when it has no start, as 0.3.0 writes it, and nobody asks the system', async () => {
    const { during, asked } = await runOn(lockWith(), { own: OWN.start, of: OWN.start });

    expect(during).toBe('held');
    expect(asked).toStrictEqual([]);
  });

  it('a process id that nobody has needs no question to the system, and a run that does not know its own start leaves it out', async () => {
    const { during, asked } = await runOn(lockWith(LOCKED), {}, false);

    expect(JSON.parse(during)).toStrictEqual({ pid: OWN.pid, started: '2026-12-23T12:00:01.000Z', command: 'prune' });
    expect(asked).toStrictEqual([]);
  });
});
