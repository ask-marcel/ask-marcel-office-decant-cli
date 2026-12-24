import { describe, expect, it } from 'bun:test';
import type { SourceKind } from '../domain/sync-state.ts';
import { err, ok } from '../domain/result.ts';
import type { MarcelCommand } from './drive-reader-marcel.ts';
import { createMarcelCall } from './drive-reader-marcel.ts';
import { createSourceWaits } from './source-waits.ts';

const MINUTE = 60_000;
const CALL_MS = 300;
const AT_ONE_TIME = 4;

type World = { readonly now: () => number; readonly after: (ms: number) => Promise<void>; readonly goTo: (end: number, done: () => boolean) => Promise<void> };

// Time that moves only when everything waits for it, from one moment that something waits for to the next.
const createWorld = (): World => {
  let time = 0;
  let waiting: ReadonlyArray<{ readonly at: number; readonly go: () => void }> = [];
  const settled = async (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  return {
    now: () => time,
    after: async (ms) => new Promise((go) => (waiting = [...waiting, { at: time + ms, go }])),
    goTo: async (end, done) => {
      await settled();
      while (!done() && waiting.length > 0) {
        const next = Math.min(...waiting.map(({ at }) => at));
        if (next > end) break;
        time = next;
        const due = waiting.filter(({ at }) => at === next);
        waiting = waiting.filter(({ at }) => at !== next);
        for (const { go } of due) go();
        await settled();
      }
      waiting = [];
      time = Math.max(time, end);
    },
  };
};

// Microsoft lets so many calls through in a minute, and asks the others to wait until the next one.
const busyAbove = (perMinute: number, world: World): MarcelCommand['execute'] => {
  let [minute, used] = [-1, 0];
  return async () => {
    await world.after(CALL_MS);
    const now = Math.floor(world.now() / MINUTE);
    if (now !== minute) [minute, used] = [now, 0];
    used += 1;
    const left = Math.ceil(((now + 1) * MINUTE - world.now()) / 1000);
    return used <= perMinute ? ok('read') : err({ type: 'api_error', status: 429, message: 'TooManyRequests', retryAfterSeconds: left });
  };
};

const SOURCES: ReadonlyArray<readonly [SourceKind, number]> = [
  ['site', 4500],
  ['mailbox', 7500],
  ['chats', 3600],
];

type Outcome = { readonly runs: number; readonly stops: number; readonly complete: ReadonlyArray<boolean> };

// Runs that are each cut after half an hour, on the same copy, until it is complete.
const runsOf = async (perMinute: number): Promise<Outcome> => {
  const copied = new Map(SOURCES.map(([kind]) => [kind, new Set<number>()] as const));
  const missing = (): boolean => SOURCES.some(([kind, items]) => copied.get(kind)?.size !== items);
  let [runs, stops] = [0, 0];
  while (missing() && runs < 12) {
    runs += 1;
    const world = createWorld();
    const looks = new Set<() => void>();
    const say = { wait: () => {}, refused: () => {}, alive: () => {}, stop: () => (stops += 1) };
    const every = (_ms: number, look: () => void): (() => void) => {
      looks.add(look);
      return () => looks.delete(look);
    };
    const sleep = async (ms: number): Promise<void> => {
      await world.after(ms);
      for (const look of [...looks]) look();
    };
    const waits = createSourceWaits({ now: world.now, sleep, every, silenceMs: 10 * MINUTE, say });
    const call = createMarcelCall({ graph: {}, fs: {}, commands: { read: { execute: busyAbove(perMinute, world) } }, waits });
    let ended = false;
    const run = async (): Promise<void> => {
      for (const [kind, items] of SOURCES) {
        const have = copied.get(kind) ?? new Set();
        const due = Array.from({ length: items }, (_, item) => item).filter((item) => !have.has(item));
        const place = async (): Promise<void> => {
          for (let item = due.shift(); item !== undefined; item = due.shift()) if ((await call('read', {})).ok) have.add(item);
        };
        await waits.source(kind, async () => Promise.all(Array.from({ length: AT_ONE_TIME }, place)));
      }
      ended = true;
    };
    void run();
    await world.goTo(30 * MINUTE, () => ended);
  }
  return { runs, stops, complete: SOURCES.map(([kind, items]) => copied.get(kind)?.size === items) };
};

describe('runs that are each cut after half an hour, with a Microsoft that lets few calls through', () => {
  for (const [perMinute, most] of [
    [100, 6],
    [300, 2],
  ] as const) {
    it(`complete every source in ${most} runs at ${perMinute} calls in a minute, and none stops for the waits`, async () => {
      expect(await runsOf(perMinute)).toEqual({ runs: most, stops: 0, complete: [true, true, true] });
    });
  }
});
