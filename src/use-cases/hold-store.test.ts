import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createLockFileFake } from '../test-helpers/lock-file-fake.ts';
import type { LockFileFake, LockFileFakeSeed } from '../test-helpers/lock-file-fake.ts';
import { createHoldStore } from './hold-store.ts';

const NOW = '2026-12-02T09:00:02.123Z';
const OWN_PID = 4242;
const OTHER_PID = 1234;

const lockOf = (pid: number, command = 'update', started = '2026-12-02T08:59:00.000Z'): string => `${JSON.stringify({ pid, started, command })}\n`;

type Held = { readonly lock: LockFileFake; readonly worked: string[]; readonly outcome: Result<string, { readonly kind: string; readonly message: string }> };

const runWith = async (seed: LockFileFakeSeed, alive: ReadonlyArray<number> = [OWN_PID, OTHER_PID], work: Result<string, string> = ok('done')): Promise<Held> => {
  const lock = createLockFileFake(seed);
  const worked: string[] = [];
  const hold = createHoldStore({ lock, alive: (pid) => alive.includes(pid), pid: OWN_PID, clock: createClockFake(NOW), kbRoot: 'C:/kb' });
  const outcome = await hold('prune', async () => {
    worked.push(lock.text ?? 'no lock');
    return work.ok ? work.value : `stopped: ${work.error}`;
  });
  return { lock, worked, outcome };
};

describe('one ask-marcel-office-sync process on one knowledge base', () => {
  it('a run takes the lock with its process, start time and command, does its work, and the lock goes at the end', async () => {
    const { lock, worked, outcome } = await runWith({});

    expect(worked).toEqual([lockOf(OWN_PID, 'prune', NOW)]);
    expect(outcome).toEqual(ok('done'));
    expect(lock.text).toBeUndefined();
  });

  it('a second ask-marcel-office-sync on a locked store stops at once, does no work, and names the process that holds it and its start time', async () => {
    const { lock, worked, outcome } = await runWith({ text: lockOf(OTHER_PID) });

    expect(worked).toHaveLength(0);
    expect(outcome).toEqual(
      err({
        kind: 'held',
        message:
          'C:/kb is in use by ask-marcel-office-sync process 1234 (update, started 2026-12-02T08:59:00.000Z). Wait for it to end, then run again. When the computer was restarted since then and this message stays, delete C:/kb/.sync.lock.',
      })
    );
    expect(lock.text).toBe(lockOf(OTHER_PID));
  });

  it('a lock left by a process that is gone is taken over', async () => {
    const { worked, outcome } = await runWith({ text: lockOf(OTHER_PID) }, [OWN_PID]);

    expect(worked).toEqual([lockOf(OWN_PID, 'prune', NOW)]);
    expect(outcome).toEqual(ok('done'));
  });

  it('a lock that goes before this run can read it is no lock with an empty text: nothing is deleted, and the run takes the store', async () => {
    const lock = createLockFileFake({ text: lockOf(OTHER_PID) });
    const read: LockFileFake['read'] = async () => {
      lock.text = undefined;
      return lock.read();
    };
    const hold = createHoldStore({ lock: { ...lock, read }, alive: () => true, pid: OWN_PID, clock: createClockFake(NOW), kbRoot: 'C:/kb' });

    expect(await hold('prune', async () => lock.text)).toEqual(ok(lockOf(OWN_PID, 'prune', NOW)));
    expect(lock.removals).toStrictEqual([]);
  });

  it('a lock file that is not a lock record, as one cut by a crash, is taken over', async () => {
    const { worked } = await runWith({ text: '{"pid":' });

    expect(worked).toEqual([lockOf(OWN_PID, 'prune', NOW)]);
  });

  it('a lock file that is JSON but no lock record is taken over, whatever process runs', async () => {
    const notLocks = [
      'null',
      '"update"',
      '{"pid":"1234","started":"x","command":"update"}',
      '{"pid":12.5,"started":"x","command":"update"}',
      '{"pid":1234,"command":"update"}',
      '{"pid":1234,"started":"x"}',
    ];
    for (const text of notLocks) {
      const { worked } = await runWith({ text }, [OWN_PID, 1234, 12.5]);

      expect(worked).toEqual([lockOf(OWN_PID, 'prune', NOW)]);
    }
  });

  it('a lock that another process took in the same moment as the takeover holds, and this run does no work', async () => {
    const { worked, outcome } = await runWith({ text: lockOf(OTHER_PID), takenBy: lockOf(5555, 'sync') }, [OWN_PID, 5555]);

    expect(worked).toHaveLength(0);
    expect(outcome.ok === false && outcome.error.message).toContain('ask-marcel-office-sync process 5555 (sync,');
  });

  it('a lock file that another process makes again during the takeover, and that does not read yet, stops this run', async () => {
    const { worked, outcome } = await runWith({ text: lockOf(OTHER_PID), takenBy: '{"pid":' }, [OWN_PID]);

    expect(worked).toHaveLength(0);
    expect(outcome).toEqual(err({ kind: 'held', message: 'another process made C:/kb/.sync.lock at the same moment' }));
  });

  it('the lock goes after a run that stopped with an error too', async () => {
    const { lock, outcome } = await runWith({}, [OWN_PID], err('signed out'));

    expect(outcome).toEqual(ok('stopped: signed out'));
    expect(lock.text).toBeUndefined();
  });

  it('a lock that names another process at the end of the run is left in place', async () => {
    const lock = createLockFileFake();
    const hold = createHoldStore({ lock, alive: () => true, pid: OWN_PID, clock: createClockFake(NOW), kbRoot: 'C:/kb' });

    await hold('update', async () => {
      lock.text = lockOf(OTHER_PID);
      return 'done';
    });

    expect(lock.text).toBe(lockOf(OTHER_PID));
  });

  it('a lock file that no longer reads as a lock record at the end of the run is left in place', async () => {
    const lock = createLockFileFake();
    const hold = createHoldStore({ lock, alive: () => true, pid: OWN_PID, clock: createClockFake(NOW), kbRoot: 'C:/kb' });

    await hold('update', async () => {
      lock.text = 'not a lock';
      return 'done';
    });

    expect(lock.text).toBe('not a lock');
  });

  it('a lock file that cannot be made stops the run with its cause, and no work is done', async () => {
    const { worked, outcome } = await runWith({ failCreate: { kind: 'write-failed', path: 'C:/kb/.sync.lock', message: 'EACCES: permission denied' } });

    expect(worked).toHaveLength(0);
    expect(outcome).toEqual(err({ kind: 'lock-failed', message: 'ask-marcel-office-sync cannot make C:/kb/.sync.lock: EACCES: permission denied' }));
  });
});
