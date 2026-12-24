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
      alive: (kind) => said.push(`alive ${kind}`),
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

  it('a wait of more than five minutes is not made, and the call says that Microsoft is busy', async () => {
    const { waits, call, slept, said, asked } = bench(() => ({ gives: throttled(302) }));

    expect(await waits.source('chats', async () => call('read', {}))).toMatchObject({ ok: false, error: { kind: 'throttled' } });
    expect(asked()).toBe(1);
    expect(slept).toHaveLength(0);
    expect(said).toHaveLength(1);
    expect(said[0]).toStartWith('busy chats 30');
  });

  it('one of five minutes is made', async () => {
    const { waits, call } = bench((at) => ({ gives: at === 1 ? throttled(300) : ok('read') }));

    expect(await waits.source('chats', async () => call('read', {}))).toEqual(ok('read'));
  });

  it('stop the source at the third time that Microsoft asks for an hour, whatever else it answers', async () => {
    const { waits, call, said, asked } = bench((at) => ({ gives: at % 2 === 0 ? ok('read') : throttled(3600) }));

    expect(await waits.source('site', async () => readMany(call, 500))).toBeUndefined();
    expect(asked()).toBe(5);
    expect(said.map((line) => line.split(' ')[0])).toEqual(['busy', 'stop']);
  });

  it('go on for hours while an answer comes between them, a refusal too', async () => {
    for (const other of [ok('read'), NOT_FOUND]) {
      const { waits, call, now } = bench((at) => ({ gives: at % 2 === 0 ? other : throttled(290) }));
      expect(await waits.source('site', async () => readMany(call, 100))).toBe(100);
      expect(now()).toBeGreaterThan(8 * 60 * MINUTE);
    }
  });

  it('stop the source after ten minutes with no answer between them', async () => {
    for (const seconds of [5, 60, 290]) {
      const { waits, call, now, said } = bench((at) => ({ gives: at < 4 ? ok('read') : throttled(seconds) }));

      expect(await waits.source('chats', async () => readMany(call, 5000))).toBeUndefined();
      expect(now()).toBeGreaterThanOrEqual(10 * MINUTE);
      expect(now()).toBeLessThan(15 * MINUTE);
      expect(said.at(-1)).toBe('stop chats');
    }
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
    expect(said).toEqual(['alive chats']);
    pass(MINUTE);

    expect(await reading).toBeUndefined();
    expect(said.at(-1)).toBe('stop chats');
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
    expect(new Set(said)).toEqual(new Set(['alive site']));
    expect(said).toHaveLength(6);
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

describe('a source that waits for something that never comes', () => {
  it('stops after an hour in which nothing of it goes on', async () => {
    const { waits, call, pass, said } = bench(() => ({ gives: ok('read') }));
    const reading = waits.source('team', async () => {
      await call('read', {});
      return new Promise<void>(() => {});
    });
    await Bun.sleep(5);
    pass(59 * MINUTE);
    expect(said).not.toContain('stop team');
    pass(MINUTE);

    expect(await Promise.race([reading, Bun.sleep(500).then(() => 'hangs')])).toBeUndefined();
    expect(said.at(-1)).toBe('stop team');
  });

  it('goes on while it converts, writes, or reads the disk for longer than that', async () => {
    for (const work of ['here', 'onDisk'] as const) {
      const { waits, pass, said } = bench(() => ({ gives: ok('read') }));
      let end = (): void => {};
      const reading = waits.source('site', async () => {
        await waits[work](async () => new Promise<void>((resolve) => (end = resolve)));
        return 'done';
      });
      pass(90 * MINUTE);
      end();

      expect(await reading).toBe('done');
      expect(said).not.toContain('stop site');
    }
  });

  it('counts the time from the last thing that ended', async () => {
    const { waits, pass, said } = bench(() => ({ gives: ok('read') }));
    const reading = waits.source('site', async () => {
      for (let at = 0; at < 4; at += 1) {
        await Bun.sleep(1);
        pass(35 * MINUTE);
        await waits.here(async () => {});
      }
      return 'done';
    });

    expect(await reading).toBe('done');
    expect(said).not.toContain('stop site');
  });
});

describe('the sources after one that got no answer at all', () => {
  const stopsAfter = async (at: Bench): Promise<number> => {
    const from = at.now();
    expect(await at.waits.source('team', async () => readMany(at.call, 500))).toBeUndefined();
    return (at.now() - from) / MINUTE;
  };

  it('stop after two minutes, until the first good answer', async () => {
    let gives = TIMEOUT;
    const at = bench(() => ({ gives, takes: MINUTE / 2 }));

    expect(await stopsAfter(at)).toBeGreaterThanOrEqual(10);
    expect(await stopsAfter(at)).toBeLessThan(4);
    expect(await stopsAfter(at)).toBeLessThan(4);

    gives = ok('read');
    await at.waits.source('site', async () => at.call('read', {}));
    gives = TIMEOUT;
    expect(await stopsAfter(at)).toBeGreaterThanOrEqual(10);
  });

  it('keep the ten minutes after one that got an answer before it stopped', async () => {
    let asked = 0;
    const at = bench(() => {
      asked += 1;
      return { gives: asked === 1 ? ok('read') : TIMEOUT, takes: MINUTE / 2 };
    });

    expect(await stopsAfter(at)).toBeGreaterThanOrEqual(10);
    expect(await stopsAfter(at)).toBeGreaterThanOrEqual(10);
  });
});

describe('a source that stopped', () => {
  const stoppedBeside = async (late: (waits: SourceWaits, wrote: string[]) => Promise<void>): Promise<ReadonlyArray<string>> => {
    const wrote: string[] = [];
    const { waits, call } = bench(() => ({ gives: throttled(3600) }));
    const reading = waits.source('site', async () => {
      const beside = late(waits, wrote);
      await readMany(call, 5);
      return beside;
    });
    expect(await reading).toBeUndefined();
    return wrote;
  };

  it('does nothing with a conversion on this computer that ends late', async () => {
    let end = (): void => {};
    const wrote = await stoppedBeside(async (waits, done) => {
      await waits.here(async () => new Promise<void>((resolve) => (end = resolve)));
      done.push('note');
    });
    end();
    await Bun.sleep(5);

    expect(wrote).toHaveLength(0);
  });

  it('does nothing with a file on this computer that the library reads late', async () => {
    let end = (): void => {};
    const wrote: string[] = [];
    const executeLocal = async (): Promise<Answer> => {
      await new Promise<void>((resolve) => (end = resolve));
      return ok('here');
    };
    const { waits } = bench(() => ({ gives: ok('read') }));
    const call = createMarcelCall({ graph: {}, fs: {}, commands: { read: { execute: async () => throttled(3600), executeLocal } }, waits });
    const reading = waits.source('site', async () => {
      const beside = call('read', {}, true).then(() => wrote.push('note'));
      await readMany(call, 5);
      return beside;
    });
    expect(await reading).toBeUndefined();
    end();
    await Bun.sleep(5);

    expect(wrote).toHaveLength(0);
  });

  it('waits for a change of the disk that has begun, and begins no other', async () => {
    const wrote = await stoppedBeside(async (waits, done) => {
      await waits.onDisk(async () => {
        await Bun.sleep(20);
        done.push('first');
      });
      done.push('after');
      await waits.onDisk(async () => done.push('second'));
    });
    expect(wrote).toEqual(['first']);
    await Bun.sleep(30);

    expect(wrote).toEqual(['first']);
  });
});

describe('the calls that belong to no source', () => {
  it('never stop, and leave a wait of an hour, with a line only inside a run', async () => {
    const { waits, call, said, asked } = bench(() => ({ gives: throttled(3600) }));

    expect(await waits.between(async () => readMany(call, 30))).toBe(30);
    expect(await readMany(call, 30)).toBe(30);
    expect(asked()).toBe(60);
    expect(said).toHaveLength(1);
    expect(said[0]).toStartWith('busy sources 3600');

    const once = bench((at) => ({ gives: at % 2 === 1 ? throttled(100) : ok('read') }));
    await once.call('read', {});
    expect(once.said).toHaveLength(0);
    await once.waits.between(async () => once.call('read', {}));
    expect(once.said).toHaveLength(1);
    expect(once.said[0]).toStartWith('wait sources 100');
  });
});
