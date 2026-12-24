import { describe, expect, it } from 'bun:test';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { createChatReaderFromCall } from './chat-reader-marcel.ts';
import type { GraphErrorShape, MarcelCall } from './drive-reader-marcel.ts';
import { createMarcelCall } from './drive-reader-marcel.ts';
import { remembered } from './remembered.ts';
import { createSourceWaits } from './source-waits.ts';
import type { SourceWaits } from './source-waits.ts';
import { createTeamReaderFromCall } from './team-reader-marcel.ts';

type Answer = Result<unknown, GraphErrorShape>;

const LIMIT_MS = 60;
const AT = '2026-09-10T08:00:00Z';

describe('an answer that is remembered', () => {
  it('is asked for one time, a refusal too', async () => {
    for (const given of [ok('me'), err('refused')]) {
      let asked = 0;
      const own = remembered(async () => {
        asked += 1;
        return given;
      });

      expect([await own(), await own()]).toEqual([given, given]);
      expect(asked).toBe(1);
    }
  });

  it('is asked for again after one that is not to be kept', async () => {
    let asked = 0;
    const own = remembered(
      async () => {
        asked += 1;
        return asked === 1 ? undefined : 'me';
      },
      (answer) => answer !== undefined
    );

    expect([await own(), await own(), await own()]).toEqual([undefined, 'me', 'me']);
    expect(asked).toBe(2);
  });

  it('is the same for two that ask together', async () => {
    let asked = 0;
    const own = remembered(async () => {
      asked += 1;
      return asked;
    });

    expect(await Promise.all([own(), own()])).toEqual([1, 1]);
  });
});

// The first question who is signed in never comes back.
const silentAtFirst = (): { readonly waits: SourceWaits; readonly call: MarcelCall; readonly asked: () => number } => {
  let asked = 0;
  const waits = createSourceWaits({
    now: () => performance.now(),
    sleep: async (ms) => Bun.sleep(ms),
    every: (_ms, look) => {
      const timer = setInterval(look, 5);
      return () => clearInterval(timer);
    },
    silenceMs: LIMIT_MS,
    say: { wait: () => {}, refused: () => {}, alive: () => {}, stop: () => {} },
  });
  const me = async (): Promise<Answer> => {
    asked += 1;
    return asked === 1 ? new Promise(() => {}) : ok({ id: 'me' });
  };
  const posts = {
    value: [
      {
        id: '1',
        messageType: 'message',
        createdDateTime: AT,
        lastModifiedDateTime: AT,
        from: { user: { id: 'me' } },
        body: { contentType: 'html', content: '<p>Hi</p>' },
        replies: [{ id: 'r1', createdDateTime: AT, lastModifiedDateTime: AT, from: { user: { id: 'me' } } }],
      },
    ],
  };
  const commands = {
    'get-current-user': { execute: me },
    'list-team-channel-messages-delta': { execute: async () => ok(posts) },
    'list-teams-chats-with-messages': { execute: async () => ok({ chats: [], hasMoreData: false }) },
  };
  return { waits, call: createMarcelCall({ graph: {}, fs: {}, commands, waits }), asked: () => asked };
};

describe('a source that stopped while it asked who is signed in', () => {
  it('does not hold the next team', async () => {
    const { waits, call, asked } = silentAtFirst();
    const reader = createTeamReaderFromCall(call);
    const read = async (team: string): Promise<boolean | undefined> => waits.source('team', async () => (await reader.postsDelta(team, 'channel', undefined)).ok);

    expect(await read('first')).toBeUndefined();
    expect(await read('second')).toBe(true);
    expect(await read('third')).toBe(true);
    expect(asked()).toBe(2);
  });

  it('does not hold the chats that are read after it', async () => {
    const { waits, call, asked } = silentAtFirst();
    const reader = createChatReaderFromCall(call);
    const read = async (): Promise<boolean | undefined> => waits.source('chats', async () => (await reader.listChats()).ok);

    expect(await read()).toBeUndefined();
    expect(await read()).toBe(true);
    expect(asked()).toBe(2);
  });
});
