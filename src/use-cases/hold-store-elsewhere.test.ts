import { describe, expect, it } from 'bun:test';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { ProcessMark } from '../domain/store-lock.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createLockFileFake } from '../test-helpers/lock-file-fake.ts';
import type { HoldStoreDeps } from './hold-store.ts';
import { createHoldStore } from './hold-store.ts';
import type { FilesError } from './ports/files.ts';
import type { LockBeat } from './ports/lock-file.ts';

// The lock of a run on another computer, or in another container, that shares the folder.
const STARTED = '2026-12-23T09:00:00.000Z';
const [HERE, THERE] = ['one pid:[4026531836]', 'one pid:[4026532700]'];
const lockAt = (where?: string, pid = 1): string =>
  `${JSON.stringify({ pid, started: STARTED, command: 'update', ...(where !== undefined && { process: 'boot a 100', where }) })}\n`;

type Scene = {
  readonly text: string;
  // The time of the file at each look, and the file itself: what happens after `pauses` waits.
  readonly time?: (pauses: number) => number | undefined;
  readonly textAt?: (pauses: number) => string | undefined;
  readonly alive?: boolean;
  readonly own?: ProcessMark | 'not known';
};

const OWN: ProcessMark = { process: 'boot a 200', where: HERE };

type Seen = {
  readonly outcome: string;
  readonly pauses: number;
  readonly shown: ReadonlyArray<string>;
  readonly removedFor: ReadonlyArray<string | undefined>;
  readonly events: ReadonlyArray<string>;
  readonly left: string | undefined;
};

const runOn = async ({ text, time = () => 0, textAt = () => text, alive = false, own = OWN }: Scene): Promise<Seen> => {
  const [lock, shown, removedFor]: [ReturnType<typeof createLockFileFake>, string[], Array<string | undefined>] = [createLockFileFake({ text }), [], []];
  const events: string[] = [];
  let pauses = 0;
  const beat: LockBeat = {
    start: () => {
      events.push('start');
      return async () => {
        events.push(lock.text === undefined ? 'stop after the release' : 'stop');
      };
    },
    look: async () => time(pauses),
    pause: async () => {
      pauses += 1;
      lock.text = textAt(pauses);
    },
  };
  const mark = own === 'not known' ? undefined : own;
  const hold = createHoldStore({
    lock: {
      ...lock,
      read: async () => (lock.text === undefined ? lock.read() : { ok: true, value: lock.text }),
      remove: async (only, where) => {
        if (only !== undefined) removedFor.push(where);
        return lock.remove(only);
      },
    },
    alive: () => alive,
    start: { own: async () => mark, of: async () => mark },
    beat,
    show: (line) => shown.push(line),
    pid: 1,
    clock: createClockFake('2026-12-23T12:00:00.000Z'),
    kbRoot: 'C:/kb',
  });
  const done = await hold('prune', async () => {
    events.push('work');
    return lock.text;
  });
  return { outcome: done.ok ? 'worked' : done.error.message, pauses, shown, removedFor, events, left: lock.text };
};

describe('a lock from another computer or container', () => {
  it('holds as soon as the time of the file moves, also when no process here has its id', async () => {
    const { outcome, pauses } = await runOn({ text: lockAt(THERE), time: (at) => (at < 3 ? 0 : 1) });

    expect(outcome).toStartWith('C:/kb is in use by ask-marcel-office-sync process 1 (update');
    expect(pauses).toBe(3);
  });

  it('holds when the time goes back: only a move counts, since the clock of a computer can be wrong', async () => {
    expect((await runOn({ text: lockAt(THERE), time: (at) => 100 - at })).outcome).toStartWith('C:/kb is in use');
  });

  it('holds also when the move comes at the last look', async () => {
    expect((await runOn({ text: lockAt(THERE), time: (at) => (at < 60 ? 0 : 1) })).outcome).toStartWith('C:/kb is in use');
  });

  it('is taken over when the time stands still for all looks, also when a process here has its id', async () => {
    for (const alive of [true, false]) {
      const { outcome, pauses, removedFor, left } = await runOn({ text: lockAt(THERE), alive });

      expect([outcome, pauses, left]).toEqual(['worked', 60, undefined]);
      expect(removedFor).toEqual([HERE]);
    }
  });

  it('is watched too when this run does not know its own place', async () => {
    expect((await runOn({ text: lockAt(HERE), own: 'not known' })).pauses).toBe(60);
  });

  it('holds when the time of the file cannot be read', async () => {
    expect((await runOn({ text: lockAt(THERE), time: () => undefined })).outcome).toStartWith('C:/kb is in use');
  });

  it('lets this run work at once when it goes away during the watch', async () => {
    const { outcome, pauses } = await runOn({ text: lockAt(THERE), textAt: (at) => (at < 2 ? lockAt(THERE) : undefined) });

    expect([outcome, pauses]).toEqual(['worked', 2]);
  });

  it('is judged again from the start when a third run takes it over during the watch', async () => {
    const third = lockAt('two pid:[4026531836]', 77);
    const { outcome } = await runOn({ text: lockAt(THERE), textAt: (at) => (at < 50 ? lockAt(THERE) : third), time: (at) => (at < 100 ? 0 : 1) });

    expect(outcome).toStartWith('C:/kb is in use by ask-marcel-office-sync process 77');
  });

  it('tells a person why the run waits, and takes the text away after it', async () => {
    const { shown } = await runOn({ text: lockAt(THERE) });

    expect(shown).toEqual(['Another computer or container left C:/kb/.sync.lock. Looking for up to 5 minutes if it still runs...', '']);
  });
});

describe('a program that leaves a part out', () => {
  const LEFT = { alive: () => false, pid: 1, clock: createClockFake(), kbRoot: 'C:/kb' };

  it('with no sign of life, judges a lock from another place by its process at once', async () => {
    const lock = createLockFileFake({ text: lockAt(THERE) });

    expect((await createHoldStore({ ...LEFT, lock })('prune', async () => 'worked')).ok).toBe(true);
  });

  it('with nobody to show it to, watches a lock from another place all the same', async () => {
    const lock = createLockFileFake({ text: lockAt(THERE) });
    let pauses = 0;
    const beat: LockBeat = {
      start: () => async () => undefined,
      look: async () => 0,
      pause: async () => {
        pauses += 1;
      },
    };

    expect((await createHoldStore({ ...LEFT, lock, beat })('prune', async () => 'worked')).ok).toBe(true);
    expect(pauses).toBe(60);
  });
});

describe('a lock that this run cannot judge or delete', () => {
  const HOLD = { pid: 2, clock: createClockFake(), kbRoot: 'C:/kb' };
  const messageOf = async (deps: Pick<HoldStoreDeps, 'lock' | 'alive' | 'start'>): Promise<string> => {
    const done = await createHoldStore({ ...HOLD, ...deps })('prune', async () => 'worked');
    return done.ok ? done.value : done.error.message;
  };
  const refusal = { kind: 'write-failed', path: 'C:/kb/.sync.lock', message: 'the disk is full' } as const;

  it('stops the run with the cause, when the old lock cannot be deleted', async () => {
    const lock = createLockFileFake({ text: lockAt(HERE) });

    expect(await messageOf({ lock: { ...lock, remove: async () => err(refusal) }, alive: () => false })).toBe(
      'ask-marcel-office-sync cannot take over C:/kb/.sync.lock: the disk is full'
    );
  });

  it('is deleted as an empty one when it cannot be read', async () => {
    const asked: Array<string | undefined> = [];
    const remove = async (only?: string): Promise<Result<void, FilesError>> => {
      asked.push(only);
      return err(refusal);
    };
    await messageOf({ lock: { create: async () => ok('exists'), read: async () => err(refusal), remove }, alive: () => false });

    expect(asked).toEqual(['']);
  });

  it('holds while a process has its id, when nobody can tell the start of that process', async () => {
    expect(await messageOf({ lock: createLockFileFake({ text: lockAt(HERE) }), alive: () => true })).toStartWith('C:/kb is in use');
  });

  it('is of 0.3.0: no start is asked for its process, since there is nothing to compare it with', async () => {
    const asked: number[] = [];
    const of = async (pid: number): Promise<undefined> => {
      asked.push(pid);
      return undefined;
    };
    const start = { own: async () => undefined, of };

    expect(await messageOf({ lock: createLockFileFake({ text: lockAt() }), alive: () => true, start })).toStartWith('C:/kb is in use');
    expect(asked).toStrictEqual([]);
  });
});

describe('a lock from here, or from 0.3.0', () => {
  it('is judged by its process at once, with no watch', async () => {
    for (const text of [lockAt(HERE), lockAt()]) {
      const { outcome, pauses, shown } = await runOn({ text });

      expect([outcome, pauses, shown]).toEqual(['worked', 0, []]);
    }
    expect((await runOn({ text: lockAt(), alive: true })).outcome).toStartWith('C:/kb is in use');
  });
});

describe('the guard of a run', () => {
  it('knows the lock during the work, looks in front of each move of the time, and lets go after the last one', async () => {
    const lock = createLockFileFake();
    const events: string[] = [];
    const guard = {
      keep: (text: string) => events.push(`keep ${text === lock.text}`),
      free: () => events.push('free'),
      look: async () => {
        events.push('look');
      },
      beforeWrite: async () => undefined,
    };
    const beat: LockBeat = {
      start: (before) => async () => {
        await before?.();
        events.push('stop');
      },
      look: async () => 0,
      pause: async () => undefined,
    };
    await createHoldStore({ lock, guard, beat, alive: () => false, pid: 1, clock: createClockFake(), kbRoot: 'C:/kb' })('prune', async () => events.push('work'));

    expect(events).toEqual(['keep true', 'work', 'look', 'stop', 'free']);
  });
});

describe('the sign of life of a run', () => {
  it('starts before the work and stops before the lock goes', async () => {
    expect((await runOn({ text: lockAt(HERE) })).events).toEqual(['start', 'work', 'stop']);
  });
});
