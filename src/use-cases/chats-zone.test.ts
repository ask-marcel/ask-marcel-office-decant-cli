import { describe, expect, it } from 'bun:test';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { rememberChatsZone } from './chats-zone.ts';

const STATE = 'kb/Chats/.sync-state.json';

const remembered = async (texts: Readonly<Record<string, string>>): Promise<string | undefined> => {
  const files = createFilesFake({ texts });
  await rememberChatsZone(files, createLoggerFake(), 'kb', 'Asia/Shanghai');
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

  it('that cannot be written is logged', async () => {
    const logger = createLoggerFake();
    const files = createFilesFake({ texts: { [STATE]: serializeChatsState(emptyChatsState()) }, failWritesMatching: 'Chats' });

    await rememberChatsZone(files, logger, 'kb', 'UTC');

    expect(logger.calls.map((call) => [call.level, call.event])).toEqual([['warn', 'chats-zone.unkept']]);
  });
});
