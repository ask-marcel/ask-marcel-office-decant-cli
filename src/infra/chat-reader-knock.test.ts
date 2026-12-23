import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { ChatReaderError } from '../use-cases/ports/chat-reader.ts';
import { createChatReaderFromCall } from './chat-reader-marcel.ts';

const CHAT = '19:aaa@thread.v2';
const BUSY: Result<never, ChatReaderError> = err({ kind: 'throttled', message: 'TooManyRequests' });

const said = (id: string): Record<string, unknown> => ({
  id,
  composetime: '2026-11-13T02:15:30.1230000Z',
  messagetype: 'Text',
  imdisplayname: 'Jane Doe',
  content: id,
  webUrl: '',
});
const page = (ids: ReadonlyArray<string>, next?: string): Result<unknown, never> => ok({ messages: ids.map(said), hasMore: next !== undefined, nextSyncState: next });

type Asked = { readonly params: Record<string, string>; readonly once: boolean };

// A read of one chat asked for `once`, with an answer for each call of its messages.
const read = async (answers: ReadonlyArray<Result<unknown, ChatReaderError>>): Promise<{ readonly ids: ReadonlyArray<string> | string; readonly asked: ReadonlyArray<Asked> }> => {
  const asked: Asked[] = [];
  const reader = createChatReaderFromCall(async (name, { since, syncState, maxPages }, _local, once = false) => {
    if (name !== 'list-teams-chat-history') return ok({ id: 'me' });
    asked.push({ params: Object.fromEntries(Object.entries({ since, syncState, maxPages }).filter((entry): entry is [string, string] => entry[1] !== undefined)), once });
    return answers[asked.length - 1] ?? BUSY;
  });
  const messages = await reader.messages(CHAT, '2026-11-01', true);
  return { ids: messages.ok ? messages.value.map(({ id }) => id) : messages.error.message, asked };
};

const KNOCK: Asked = { params: { since: '2026-11-01T00:00:00Z', maxPages: '1' }, once: true };

describe('a chat that Teams refused in the runs before', () => {
  it('costs one call of one page, with no retry, while Teams refuses it', async () => {
    expect(await read([BUSY])).toEqual({ ids: 'TooManyRequests', asked: [KNOCK] });
  });

  it('costs no more when that page is the whole read', async () => {
    expect(await read([page(['1', '2'])])).toEqual({ ids: ['1', '2'], asked: [KNOCK] });
  });

  it('is read from its start with the retries when Teams answers and has more, so a long chat arrives', async () => {
    const { ids, asked } = await read([page(['1'], 'next'), page(['1', '2'], 'later'), page(['3'])]);

    expect(ids).toEqual(['1', '2', '3']);
    expect(asked).toEqual([KNOCK, { params: { since: '2026-11-01T00:00:00Z' }, once: false }, { params: { syncState: 'later' }, once: false }]);
  });

  it('stays refused when a later page is refused after its retries', async () => {
    expect((await read([page(['1'], 'next'), page(['1'], 'later'), BUSY])).ids).toBe('TooManyRequests');
  });
});
