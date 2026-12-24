import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { GraphErrorShape, MarcelCall } from './drive-reader-marcel.ts';
import { createMarcelCall } from './drive-reader-marcel.ts';
import { createSourceWaits } from './source-waits.ts';
import type { SourceWaits } from './source-waits.ts';

const MINUTE = 60_000;

type Answer = Result<unknown, GraphErrorShape>;
type Bench = {
  readonly waits: SourceWaits;
  readonly call: MarcelCall;
  readonly slept: number[];
  readonly said: string[];
  readonly asked: () => number;
  readonly now: () => number;
  // Lets time go on, and looks at the source as its timer does.
  readonly pass: (ms: number) => void;
  // How many sources are looked at.
  readonly looked: () => number;
};

// A clock that only waits and slow answers move. `answer` is what Microsoft says, and how long it takes.
const bench = (answer: (at: number) => { readonly gives: Answer; readonly takes?: number }, onDisk: () => Answer = () => ok('here')): Bench => {
  let time = 0;
  let asked = 0;
  const looks = new Set<() => void>();
  const slept: number[] = [];
  const said: string[] = [];
  const pass = (ms: number): void => {
    time += ms;
    for (const look of [...looks]) look();
  };
  const waits = createSourceWaits({
    now: () => time,
    sleep: async (ms) => {
      slept.push(ms);
      pass(ms);
    },
    every: (_ms, look) => {
      looks.add(look);
      return () => looks.delete(look);
    },
    silenceMs: 10 * MINUTE,
    say: {
      wait: (kind, ms) => said.push(`wait ${kind ?? 'sources'} ${Math.round(ms / 1000)}`),
      refused: (kind, ms) => said.push(`busy ${kind ?? 'sources'} ${Math.round(ms / 1000)}`),
      stop: (kind) => said.push(`stop ${kind}`),
    },
  });
  const execute = async (): Promise<Answer> => {
    asked += 1;
    const { gives, takes } = answer(asked);
    pass(takes ?? 0);
    return gives;
  };
  const call = createMarcelCall({ graph: {}, fs: {}, commands: { read: { execute, executeLocal: async () => onDisk() } }, waits });
  return { waits, call, slept, said, asked: () => asked, now: () => time, pass, looked: () => looks.size };
};

const throttled = (retryAfterSeconds: number): Answer => err({ type: 'api_error', status: 429, message: 'TooManyRequests', retryAfterSeconds });
const TIMEOUT: Answer = err({ type: 'network_error', message: 'timeout' });
const NOT_FOUND: Answer = err({ type: 'api_error', status: 404, message: 'gone' });
const NO_TOKEN: Answer = err({ type: 'auth_failed', message: 'the helper was stopped' });

const readMany = async (call: MarcelCall, times: number): Promise<number> => {
  for (let at = 0; at < times; at += 1) await call('read', {});
  return times;
};

describe('the waits of one source', () => {
  it('are kept and said when they are short, and the call is made again', async () => {
    const { waits, call, slept, said } = bench((at) => ({ gives: at === 1 ? throttled(40) : ok('read') }));

    expect(await waits.source('chats', async () => call('read', {}))).toEqual(ok('read'));
    expect(Math.round(slept[0] ?? 0)).toBeGreaterThanOrEqual(40_000);
    expect(said).toHaveLength(1);
    expect(said[0]).toStartWith('wait chats 4');
  });

  it('a wait of a few seconds gets no line', async () => {
    const { waits, call, said } = bench((at) => ({ gives: at === 1 ? throttled(5) : ok('read') }));
    await waits.source('chats', async () => call('read', {}));

    expect(said).toHaveLength(0);
  });

  it('a wait longer than the time left is not made, and the call says that Microsoft is busy', async () => {
    const { waits, call, slept, said, asked } = bench(() => ({ gives: throttled(600) }));

    expect(await waits.source('chats', async () => call('read', {}))).toMatchObject({ ok: false, error: { kind: 'throttled' } });
    expect(asked()).toBe(1);
    expect(slept).toHaveLength(0);
    expect(said).toHaveLength(1);
    expect(said[0]).toStartWith('busy chats 600');
  });

  it('a wait of more than five minutes is not made in a source that has run for a day', async () => {
    const { waits, call, slept, pass } = bench(() => ({ gives: throttled(3600) }));
    await waits.source('site', async () => {
      pass(24 * 60 * MINUTE);
      return call('read', {});
    });

    expect(slept).toHaveLength(0);
  });

  it('stop the source at the tenth time that Microsoft asks for an hour, whatever else it answers', async () => {
    const { waits, call, said, asked } = bench((at) => ({ gives: at % 2 === 0 ? ok('read') : throttled(3600) }));

    expect(await waits.source('site', async () => readMany(call, 500))).toBeUndefined();
    expect(asked()).toBe(19);
    expect(said.map((line) => line.split(' ')[0])).toEqual(['busy', 'stop']);
  });

  it('stop the source when ten calls in a row are refused with no time left', async () => {
    const { waits, call, said, asked } = bench(() => ({ gives: throttled(290) }));

    expect(await waits.source('chats', async () => readMany(call, 500))).toBeUndefined();
    expect(asked()).toBe(10);
    expect(said.at(-1)).toBe('stop chats');
  });

  it('do not stop it while other calls get an answer, a refusal too', async () => {
    for (const other of [ok('read'), NOT_FOUND]) {
      const { waits, call } = bench((at) => ({ gives: at % 5 === 0 ? other : throttled(290) }));
      expect(await waits.source('site', async () => readMany(call, 100))).toBe(100);
    }
  });

  it('come to five minutes, and to a quarter of the time the source runs', async () => {
    const waited = async (takes: number): Promise<number> => {
      const { waits, call, slept } = bench((at) => ({ gives: at % 2 === 0 ? ok('read') : throttled(60), takes }));
      await waits.source('site', async () => readMany(call, 30));
      return slept.length;
    };

    expect(await waited(0)).toBeLessThan(8);
    expect(await waited(0)).toBeGreaterThan(3);
    expect(await waited(2 * MINUTE)).toBe(30);
  });

  it('are counted one time when calls wait together', async () => {
    let time = 0;
    const done: Array<() => void> = [];
    const waits = createSourceWaits({
      now: () => time,
      sleep: async () => new Promise<void>((resolve) => done.push(resolve)),
      every: () => () => {},
      silenceMs: 60 * MINUTE,
      say: { wait: () => {}, refused: () => {}, stop: () => {} },
    });
    const reading = waits.source('site', async () => {
      const together = [1, 2, 3, 4].map(async () => waits.pause(4 * MINUTE));
      await Bun.sleep(1);
      time = 4 * MINUTE;
      for (const resolve of done.splice(0)) resolve();
      const first = await Promise.all(together);
      const tooLong = await waits.pause(3 * MINUTE);
      const fits = waits.pause(MINUTE);
      await Bun.sleep(1);
      for (const resolve of done) resolve();
      return [...first, tooLong, await fits];
    });

    expect(await reading).toEqual([true, true, true, true, false, true]);
  });

  it('are counted from the first to the last when they overlap', async () => {
    let time = 0;
    const done: Array<() => void> = [];
    const waits = createSourceWaits({
      now: () => time,
      sleep: async () => new Promise<void>((resolve) => done.push(resolve)),
      every: () => () => {},
      silenceMs: 60 * MINUTE,
      say: { wait: () => {}, refused: () => {}, stop: () => {} },
    });
    const reading = waits.source('site', async () => {
      const first = waits.pause(4 * MINUTE);
      await Bun.sleep(1);
      time = 2 * MINUTE;
      const second = waits.pause(2 * MINUTE);
      await Bun.sleep(1);
      time = 4 * MINUTE;
      for (const resolve of done) resolve();
      await Promise.all([first, second]);
      return waits.pause(3 * MINUTE);
    });

    expect(await reading).toBe(false);
  });

  it('start anew with each source', async () => {
    const { waits, call } = bench((at) => ({ gives: at % 2 === 1 ? throttled(200) : ok('read') }));
    for (const kind of ['mailbox', 'calendar', 'chats'] as const) expect(await waits.source(kind, async () => call('read', {}))).toEqual(ok('read'));
  });
});

describe('a source that gets no answer', () => {
  it('stops after ten minutes of calls that time out or get no token', async () => {
    for (const [gives, takes] of [
      [TIMEOUT, MINUTE],
      [NO_TOKEN, 1.5 * MINUTE],
    ] as const) {
      const { waits, call, now, said } = bench(() => ({ gives, takes }));
      expect(await waits.source('chats', async () => readMany(call, 500))).toBeUndefined();
      expect(now()).toBeLessThan(13 * MINUTE);
      expect(said.at(-1)).toBe('stop chats');
    }
  });

  it('stops while a call never comes back', async () => {
    const { waits, said, pass } = bench(() => ({ gives: ok('read') }));
    const reading = waits.source('chats', async () =>
      waits.asked(
        async () => new Promise<never>(() => {}),
        () => true
      )
    );
    pass(9 * MINUTE);
    expect(said).toHaveLength(0);
    pass(MINUTE);

    expect(await reading).toBeUndefined();
    expect(said).toEqual(['stop chats']);
  });

  it('goes on while one call hangs and the others get answers, and is looked at only while it runs', async () => {
    const { waits, call, pass, said, looked } = bench(() => ({ gives: ok('read'), takes: MINUTE }));
    const reading = waits.source('site', async () => {
      const hangs = waits.asked(
        async () => new Promise<never>(() => {}),
        () => true
      );
      return Promise.race([hangs, readMany(call, 30)]);
    });

    expect(looked()).toBe(1);
    expect(await reading).toBe(30);
    expect(looked()).toBe(0);
    pass(60 * MINUTE);
    expect(said).toHaveLength(0);
  });

  it('is not one whose file on disk fails after a long time', async () => {
    let slow = (): void => {};
    const { waits, call, pass } = bench(
      () => ({ gives: ok('read') }),
      () => {
        slow();
        return TIMEOUT;
      }
    );
    slow = () => pass(11 * MINUTE);

    expect(await waits.source('site', async () => call('read', {}, true))).toMatchObject({ ok: false });
  });

  it('does nothing more after the stop, when the call comes back late too', async () => {
    let answer = (): void => {};
    const after: string[] = [];
    const { waits, call, pass, asked } = bench(() => ({ gives: ok('read') }));
    const reading = waits.source('chats', async () => {
      void Bun.sleep(1).then(async () => call('read', {}));
      await waits.asked(
        async () => new Promise<void>((resolve) => (answer = resolve)),
        () => true
      );
      after.push('wrote');
    });
    pass(11 * MINUTE);
    expect(await reading).toBeUndefined();
    answer();
    await Bun.sleep(5);

    expect(asked()).toBe(0);
    expect(after).toHaveLength(0);
  });

  it('is not one that works for long on what it has', async () => {
    const { waits, call, pass } = bench(() => ({ gives: ok('read') }));
    const long = waits.source('site', async () => {
      await call('read', {});
      pass(30 * MINUTE);
      await call('read', {}, true);
      return call('read', {});
    });

    expect(await long).toEqual(ok('read'));
  });

  it('a download that failed after minutes is not made again in this run', async () => {
    const { waits, call, asked } = bench(() => ({ gives: TIMEOUT, takes: 5 * MINUTE }));

    expect(await waits.source('site', async () => call('read', {}))).toMatchObject({ ok: false, error: { kind: 'transient' } });
    expect(asked()).toBe(1);
  });
});

describe('the calls that belong to no source', () => {
  it('never stop, and wait for five minutes in all, with a line only inside a run', async () => {
    const { waits, call, said, asked } = bench(() => ({ gives: throttled(600) }));

    expect(await waits.between(async () => readMany(call, 30))).toBe(30);
    expect(await readMany(call, 30)).toBe(30);
    expect(asked()).toBe(60);
    expect(said).toHaveLength(1);
    expect(said[0]).toStartWith('busy sources 600');

    const once = bench((at) => ({ gives: at % 2 === 1 ? throttled(100) : ok('read') }));
    await once.call('read', {});
    expect(once.said).toHaveLength(0);
    await once.waits.between(async () => once.call('read', {}));
    expect(once.said).toHaveLength(1);
    expect(once.said[0]).toStartWith('wait sources 100');
  });
});
