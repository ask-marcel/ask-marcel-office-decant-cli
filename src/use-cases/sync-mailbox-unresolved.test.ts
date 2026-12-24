import { describe, expect, it } from 'bun:test';
import { parseUnresolved } from '../domain/unresolved-mail.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { ok } from '../domain/result.ts';
import { threadIdOf } from '../domain/thread-id.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { MailReaderError } from './ports/mail-reader.ts';
import { createSyncMailbox } from './sync-mailbox.ts';
import type { SourceRun } from './sync-site.ts';

const STATE = 'kb/Mailbox/.sync-state.json';
const BUSY: MailReaderError = { kind: 'throttled', message: 'TooManyRequests' };
const GONE: MailReaderError = { kind: 'permanent', status: 404, message: 'ErrorItemNotFound' };

const message = (id: string, over: Partial<MailMessage> = {}): MailMessage => ({
  id,
  conversationId: `conv-${id}`,
  subject: `RE: Budget ${id}`,
  received: '2026-09-08T09:00:00Z',
  hasAttachments: false,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
  ...over,
});

const removed = (id: string): MailMessage => message(id, { conversationId: '', isDeleted: true });

type Seed = {
  readonly messages?: ReadonlyArray<MailMessage>;
  readonly refuse?: Readonly<Record<string, MailReaderError>>;
  readonly texts?: MailReaderError;
  readonly since?: string;
};

type Ran = { readonly run: SourceRun; readonly asked: ReadonlyArray<string>; readonly rendered: ReadonlyArray<string> };

// One run on the disk the run before left. `refuse` holds the refusal of the headers of a message, and
// `texts` the refusal of each text.
const run = async (files: FilesFake, { messages = [], refuse = {}, texts, since }: Seed = {}): Promise<Ran> => {
  const reader = createMailReaderFake({ folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }], pages: [{ messages, skipped: 0, deltaLink: 'cursor' }] });
  const asked: string[] = [];
  const rendered: string[] = [];
  const syncMailbox = createSyncMailbox({
    files,
    clock: createClockFake('2026-09-10T14:00:00Z'),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    reader: {
      ...reader,
      messageHeaders: async (id) => {
        asked.push(id);
        const refusal = refuse[id];
        return refusal === undefined ? ok([{ name: 'Message-ID', value: `<${id}@example.com>` }]) : { ok: false, error: refusal };
      },
    },
    renderThread: async (input) => {
      if (texts !== undefined) return { ok: false, error: texts };
      rendered.push(...input.conversationIds);
      const record = {
        folder: input.threadId,
        conversationIds: input.conversationIds,
        file: `threads/${input.threadId}/note.md`,
        messageIds: ['m'],
        lastMessage: '',
        attachments: [],
        inlineImages: [],
      };
      return ok({ kind: 'rendered', thread: { record, linked: {}, attachments: {}, filesSkipped: [], filesFailed: [] } });
    },
  });
  const done = await syncMailbox({ maxBytes: 1024, concurrency: 1, dryRun: false, since });
  if (!done.ok) throw new Error(done.error.message);
  return { run: done.value, asked, rendered };
};

const stateOf = (files: FilesFake): Record<string, unknown> => JSON.parse(files.written.get(STATE) ?? '{}') as Record<string, unknown>;

const FAILED = [{ path: 'thread Budget a', reason: 'its headers could not be read: TooManyRequests' }];

describe('a first copy in which Microsoft refuses every read of the mail', () => {
  const messages = [message('a'), message('b')];

  it('names each conversation as failed, whichever read was refused, and the next run files them all', async () => {
    const headers = createFilesFake();
    const texts = createFilesFake();

    const noHeaders = await run(headers, { messages, refuse: { a: BUSY, b: BUSY } });
    const noTexts = await run(texts, { messages, texts: BUSY });

    for (const { run: refused } of [noHeaders, noTexts]) {
      expect(refused.summary).toMatchObject({ converted: 0, failed: 2 });
      expect(refused.notes.failed.map(({ path }) => path).toSorted(compareText)).toEqual(['thread Budget a', 'thread Budget b']);
    }
    for (const files of [headers, texts]) {
      const next = await run(files);
      expect(next.rendered.toSorted(compareText)).toEqual(['conv-a', 'conv-b']);
      expect(next.run.summary).toMatchObject({ converted: 2, failed: 0 });
    }
  });
});

describe('a new conversation whose headers Microsoft refuses', () => {
  it('is named as failed in each run, and filed by the first run that gets them, with nothing new in the mailbox', async () => {
    const files = createFilesFake();
    const first = await run(files, { messages: [message('a')], refuse: { a: BUSY } });
    const second = await run(files, { refuse: { a: BUSY } });
    const third = await run(files);
    const fourth = await run(files);

    for (const refused of [first, second]) {
      expect(refused.run.summary.failed).toBe(1);
      expect(refused.run.notes.failed).toEqual(FAILED);
      expect(refused.rendered).toStrictEqual([]);
    }
    expect(third.rendered).toEqual(['conv-a']);
    expect(third.run.summary).toMatchObject({ converted: 1, failed: 0 });
    expect(stateOf(files)['conversations']).toEqual({ 'conv-a': { threadId: threadIdOf('<a@example.com>'), root: '<a@example.com>' } });
    expect(stateOf(files)['unresolved']).toBeUndefined();
    expect(fourth.asked).toStrictEqual([]);
  });

  it('is asked for by its oldest message, also when a reply came in between, and is filed one time', async () => {
    const files = createFilesFake();
    await run(files, { messages: [message('a')], refuse: { a: BUSY } });
    const reply = message('b', { conversationId: 'conv-a', received: '2026-09-09T09:00:00Z' });

    const next = await run(files, { messages: [reply] });

    expect(next.asked).toEqual(['a']);
    expect(next.rendered).toEqual(['conv-a']);
  });

  it('keeps the replies that came while it was refused, and is filed by one of them when the oldest is gone', async () => {
    const files = createFilesFake();
    const reply = message('b', { conversationId: 'conv-a', received: '2026-09-09T09:00:00Z' });
    await run(files, { messages: [message('a')], refuse: { a: BUSY } });
    await run(files, { messages: [reply], refuse: { a: BUSY } });

    const next = await run(files, { refuse: { a: GONE } });

    expect(next.asked).toEqual(['a', 'b']);
    expect(next.rendered).toEqual(['conv-a']);
  });

  it('is asked for by its oldest message, also when a sweep brings that message again', async () => {
    const files = createFilesFake();
    const reply = message('b', { conversationId: 'conv-a', received: '2026-09-09T09:00:00Z' });
    await run(files, { messages: [message('a'), reply], refuse: { a: BUSY } });

    const next = await run(files, { messages: [message('a', { isRead: true })] });

    expect(next.asked).toEqual(['a']);
  });

  it('does not stop the others of the run', async () => {
    const files = createFilesFake();

    const first = await run(files, { messages: [message('a'), message('b', { received: '2026-09-09T09:00:00Z' })], refuse: { a: BUSY } });

    expect(first.rendered).toEqual(['conv-b']);
    expect(first.run.summary).toMatchObject({ converted: 1, failed: 1 });
  });

  it('is named (no subject) when it has none', async () => {
    const first = await run(createFilesFake(), { messages: [message('a', { subject: '' })], refuse: { a: BUSY } });

    expect(first.run.notes.failed[0]?.path).toBe('thread (no subject)');
  });
});

describe('a message that is gone when its headers are asked for', () => {
  it('is passed over for the next message of its conversation', async () => {
    const files = createFilesFake();
    const later = message('b', { conversationId: 'conv-a', received: '2026-09-09T09:00:00Z' });

    const first = await run(files, { messages: [message('a'), later], refuse: { a: GONE } });

    expect(first.asked).toEqual(['a', 'b']);
    expect(first.rendered).toEqual(['conv-a']);
  });

  it('is asked for one more time in the next run, and files the conversation when it is there after all', async () => {
    const files = createFilesFake();

    const first = await run(files, { messages: [message('a')], refuse: { a: GONE } });
    const second = await run(files);

    expect(first.run.notes.failed).toEqual([{ path: 'thread Budget a', reason: 'its headers could not be read: Microsoft 365 did not find the message' }]);
    expect(second.rendered).toEqual(['conv-a']);
  });

  it('leaves nothing to ask for when it was the only one, and the next run does not find it either', async () => {
    const files = createFilesFake();
    await run(files, { messages: [message('a')], refuse: { a: GONE } });

    const second = await run(files, { refuse: { a: GONE } });

    expect(second.asked).toEqual(['a']);
    expect(second.run.summary.failed).toBe(0);
    expect(stateOf(files)['unresolved']).toBeUndefined();
  });

  it('has its own two tries: another message of the conversation that is not found later is asked for once more', async () => {
    const files = createFilesFake();
    const later = message('b', { conversationId: 'conv-a', received: '2026-09-09T09:00:00Z' });
    await run(files, { messages: [message('a'), later], refuse: { a: GONE, b: BUSY } });

    const second = await run(files, { refuse: { a: GONE, b: GONE } });
    const third = await run(files);

    expect(second.asked).toEqual(['a', 'b']);
    expect(second.run.summary.failed).toBe(1);
    expect(third.asked).toEqual(['b']);
    expect(third.rendered).toEqual(['conv-a']);
  });

  it('keeps its first try when a sweep brings another message in between', async () => {
    const files = createFilesFake();
    const later = message('b', { conversationId: 'conv-a', received: '2026-09-09T09:00:00Z' });
    await run(files, { messages: [message('a')], refuse: { a: GONE } });

    await run(files, { messages: [later], refuse: { a: GONE, b: GONE } });

    expect(stateOf(files)['unresolved']).toMatchObject({ 'conv-a': { messageIds: ['b'], notFound: ['b'] } });
  });

  it('is asked for no more once a sweep says it was removed', async () => {
    const files = createFilesFake();
    await run(files, { messages: [message('a')], refuse: { a: BUSY } });

    const next = await run(files, { messages: [removed('a')] });

    expect(next.asked).toStrictEqual([]);
    expect(next.run.summary.failed).toBe(0);
    expect((await run(files)).asked).toStrictEqual([]);
  });
});

describe('a mailbox that Microsoft refuses for a while', () => {
  const day = (at: number): string => `2026-09-0${String(at)}T09:00:00Z`;
  const five = ['a', 'b', 'c', 'd', 'e'].map((id, at) => message(id, { received: day(at + 1) }));

  it('is asked for three conversations in a row at most, and the rest wait and are named too', async () => {
    const files = createFilesFake();

    const first = await run(files, { messages: five, refuse: { a: BUSY, b: BUSY, c: BUSY } });
    const next = await run(files);

    expect(first.asked).toEqual(['a', 'b', 'c']);
    expect(first.run.summary.failed).toBe(5);
    expect(next.rendered.toSorted(compareText)).toEqual(['conv-a', 'conv-b', 'conv-c', 'conv-d', 'conv-e']);
  });

  it('is not said to refuse a conversation whose only message was removed', async () => {
    const files = createFilesFake();
    await run(files, { messages: five, refuse: { a: BUSY, b: BUSY, c: BUSY } });

    const next = await run(files, { messages: [removed('e')], refuse: { a: BUSY, b: BUSY, c: BUSY, d: BUSY } });

    expect(next.run.summary.failed).toBe(4);
  });

  it('is asked on when one of them is answered in between', async () => {
    const first = await run(createFilesFake(), { messages: five, refuse: { a: BUSY, b: BUSY, d: BUSY, e: BUSY } });

    expect(first.asked).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(first.run.summary.failed).toBe(4);
  });
});

describe('conversations that Microsoft refuses on every day', () => {
  const DENIED: MailReaderError = { kind: 'permanent', status: 403, message: 'no access' };
  const ENDED: MailReaderError = { kind: 'auth', message: 'sign in' };
  const all = ['a', 'b', 'c', 'd'];
  const four = all.map((id) => message(id));
  const refusing = (error: MailReaderError): Readonly<Record<string, MailReaderError>> => Object.fromEntries(all.map((id) => [id, error]));

  it('are all asked for when each is refused for itself, and do not keep a new one from its turn', async () => {
    const files = createFilesFake();
    const first = await run(files, { messages: four, refuse: refusing(DENIED) });

    const next = await run(files, { messages: [message('new')], refuse: refusing(DENIED) });

    expect(first.asked).toEqual(all);
    expect(next.asked).toEqual(['new', ...all]);
    expect(next.rendered).toEqual(['conv-new']);
    expect(next.run.summary).toMatchObject({ converted: 1, failed: 4 });
  });

  it('come after a new one when Microsoft is busy for them, and take turns', async () => {
    const files = createFilesFake();
    await run(files, { messages: four, refuse: refusing(BUSY) });

    const next = await run(files, { messages: [message('new')], refuse: refusing(BUSY) });
    const last = await run(files, { refuse: refusing(BUSY) });

    expect(next.asked).toEqual(['new', 'd', 'a', 'b']);
    expect(next.run.summary.failed).toBe(4);
    expect(last.asked).toEqual(['c', 'd', 'a']);
  });

  it('are asked for three times at most when the sign-in ended', async () => {
    const first = await run(createFilesFake(), { messages: four, refuse: refusing(ENDED) });

    expect(first.asked).toEqual(['a', 'b', 'c']);
    expect(first.run.summary.failed).toBe(4);
  });
});

describe('a kept conversation of which the sweep brings an old message again', () => {
  const old = message('old', { conversationId: 'conv', received: '2026-08-01T09:00:00Z' });

  for (const [name, newest] of Object.entries({
    'a flag': message('new', { conversationId: 'conv', received: '2026-08-06T09:00:00Z', flag: 'flagged' }),
    'the day of its last message': message('new', { conversationId: 'conv', received: '2026-09-08T09:00:00Z' }),
  })) {
    it(`keeps ${name}, so a prune does not take it away`, async () => {
      const files = createFilesFake();
      await run(files, { messages: [old, newest], refuse: { old: BUSY } });
      await run(files, { messages: [old], refuse: { old: BUSY } });
      files.written.set(STATE, JSON.stringify({ ...stateOf(files), prunedBefore: '2026-09-01' }));

      const next = await run(files);

      expect(next.rendered).toEqual(['conv']);
    });
  }
});

describe('a kept conversation out of reach', () => {
  it('is let go when the kept day is after its last message, and kept when it is that day', async () => {
    const early = createFilesFake();
    await run(early, { messages: [message('a')], refuse: { a: BUSY } });
    const same = createFilesFake();
    await run(same, { messages: [message('a')], refuse: { a: BUSY } });

    expect((await run(early, { since: '2026-09-09' })).asked).toStrictEqual([]);
    expect((await run(same, { since: '2026-09-08' })).asked).toEqual(['a']);
  });

  it('is let go when a prune would delete it now, but not while it is live', async () => {
    const ask = async (live: boolean): Promise<ReadonlyArray<string>> => {
      const files = createFilesFake();
      await run(files, { messages: [message('a', live ? { flag: 'flagged' } : {})], refuse: { a: BUSY } });
      files.written.set(STATE, JSON.stringify({ ...stateOf(files), prunedBefore: '2026-09-09' }));
      return (await run(files)).asked;
    };

    expect(await ask(false)).toStrictEqual([]);
    expect(await ask(true)).toEqual(['a']);
  });
});

describe('the kept conversations of a state, read back', () => {
  const whole = { messageIds: ['a'], last: '2026-09-08T09:00:00Z', subject: 'Budget', live: true, reason: 'busy' };

  it('are whole entries, with nothing for what is no text', () => {
    expect(parseUnresolved({ x: whole })).toStrictEqual({ unresolved: { x: whole } });
    expect(parseUnresolved({ x: { ...whole, notFound: ['a', 5] } })).toStrictEqual({ unresolved: { x: { ...whole, notFound: ['a'] } } });
    expect(parseUnresolved({ x: { messageIds: ['a', 5], last: 1 } })).toStrictEqual({ unresolved: { x: { messageIds: ['a'], last: '', subject: '', live: false, reason: '' } } });
  });

  it('are none for an entry with no message, or for no map', () => {
    for (const raw of [undefined, null, 'x', {}, { x: 'y' }, { x: null }, { x: { messageIds: [] } }, { x: { messageIds: 'a' } }]) expect(parseUnresolved(raw)).toStrictEqual({});
  });
});
