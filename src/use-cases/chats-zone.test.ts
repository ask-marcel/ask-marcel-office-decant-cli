import { describe, expect, it } from 'bun:test';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import { err } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { rememberChatsZone } from './chats-zone.ts';

const STATE = 'kb/Chats/.sync-state.json';

const remembered = async (texts: Readonly<Record<string, string>>): Promise<string | undefined> => {
  const files = createFilesFake({ texts });
  await rememberChatsZone(files, 'kb', 'Asia/Shanghai');
  return files.writeLog.length === 0 ? undefined : files.written.get(STATE);
};

describe('the zone of chats that do not say it', () => {
  it('is written down with them', async () => {
    expect(await remembered({ [STATE]: serializeChatsState(emptyChatsState()) })).toBe(serializeChatsState({ ...emptyChatsState(), zone: 'Asia/Shanghai' }));
  });

  it('stays as it is in chats that say it, and nothing is written with no chats or with a state that does not read', async () => {
    expect(await remembered({ [STATE]: serializeChatsState({ ...emptyChatsState(), zone: 'UTC' }) })).toBeUndefined();
    expect(await remembered({})).toBeUndefined();
    expect(await remembered({ [STATE]: 'not json' })).toBeUndefined();
    expect(await remembered({ [STATE]: '{ "version": 99 }' })).toBeUndefined();
  });

  it('that cannot be written is an error that names the file and the zone that stays', async () => {
    const files = createFilesFake({ texts: { [STATE]: serializeChatsState(emptyChatsState()) }, failWritesMatching: 'Chats' });

    const kept = await rememberChatsZone(files, 'kb', 'UTC');

    expect(kept).toMatchObject({ ok: false, error: { step: 'keepZone', cause: 'write-failed' } });
    expect(kept.ok ? '' : kept.error.message).toStartWith(`the time zone stays UTC, since ${STATE} cannot be read or written: `);
  });

  it('is an error too when the state is there and does not open, and none when there are no chats', async () => {
    const files = createFilesFake({});
    const locked: FilesFake = { ...files, readText: async (path) => err({ kind: 'read-failed', path, message: 'busy' }) };

    expect(await rememberChatsZone(locked, 'kb', 'UTC')).toMatchObject({ ok: false, error: { step: 'keepZone' } });
    expect(await rememberChatsZone(files, 'kb', 'UTC')).toEqual({ ok: true, value: undefined });
  });
});
