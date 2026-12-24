import { describe, expect, it } from 'bun:test';
import { owedFile, spentFiles, threadOf } from '../domain/mail-state.ts';
import { ok } from '../domain/result.ts';
import { depsOf } from '../test-helpers/ask-again-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { message } from '../test-helpers/thread-harness.ts';
import type { RenderThread } from './render-thread.ts';
import { createSyncGroup } from './sync-group.ts';
import { createSyncMailbox } from './sync-mailbox.ts';

const GONE = { path: 'Old.docx', reason: 'permanent: 404 itemNotFound' };
const BUSY = { path: 'New.docx', reason: 'throttled: slow down' };
const TODAY = '2026-09-10';

// When the last message of the conversation came.
let delivered = '';

// A thread that lands each time without the files that `failing` names, and the count of its writes.
const landing = (failing: () => ReadonlyArray<typeof GONE>, written: string[]): RenderThread => {
  const render: RenderThread = async (input) => {
    written.push(input.threadId);
    const record = {
      folder: 't',
      conversationIds: ['conv'],
      file: 'threads/t/note.md',
      messageIds: ['m1'],
      lastMessage: delivered,
      attachments: [],
      inlineImages: [],
      files: [],
    };
    return ok({ kind: 'rendered', thread: { record, linked: {}, attachments: {}, filesSkipped: [], filesFailed: failing() } });
  };
  return render;
};

type Step = { readonly answer: number; readonly files: FilesFake; readonly day: number; readonly render: RenderThread };

const mailRun = async (step: Step): Promise<void> => {
  const mail = message({ id: `m${step.answer}`, conversationId: 'conv' });
  const reader = createMailReaderFake({
    conversations: { conv: [mail] },
    folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }],
    pages: [{ messages: step.answer > 0 ? [mail] : [], skipped: 0, deltaLink: 'cursor' }],
  });
  const turn = { files: step.files, now: `2026-09-${10 + step.day}T10:00:00Z`, refused: false, first: false };
  await createSyncMailbox({ ...depsOf(turn), reader, renderThread: step.render })({ maxBytes: 1000, concurrency: 1, dryRun: false });
};

const groupRun = async (step: Step): Promise<void> => {
  if (step.answer > 0) delivered = `2026-09-${10 + step.day}T09:00:00Z`;
  const reader = createGroupReaderFake({ threads: { g1: [{ id: 'conv', topic: 'Budget', lastDelivered: delivered, hasAttachments: true }] } });
  const turn = { files: step.files, now: `2026-09-${10 + step.day}T10:00:00Z`, refused: false, first: false };
  await createSyncGroup({ ...depsOf(turn), reader, renderThreadFor: () => step.render })({
    group: { id: 'g1', name: 'Finance', mail: 'finance@example.com' },
    maxBytes: 1000,
    concurrency: 1,
    dryRun: false,
  });
};

describe.each([
  ['a mail', mailRun],
  ['a group post', groupRun],
])('a file that is refused for good, in the conversation of %s', (_, run) => {
  // How many times the conversation was written after each run. A run with an answer brings a new message.
  const writes = async (answers: ReadonlyArray<number>, failing: (at: number) => ReadonlyArray<typeof GONE>): Promise<ReadonlyArray<number>> => {
    const files = createFilesFake();
    const written: string[] = [];
    const counts: number[] = [];
    for (const [day, answer] of answers.entries()) {
      await run({ answer, files, day, render: landing(() => failing(day), written) });
      counts.push(written.length);
    }
    return counts;
  };

  it('has three tries, and one with each later answer', async () => {
    expect(await writes([1, 0, 0, 0, 2, 0, 0, 3, 0], () => [GONE])).toEqual([1, 2, 3, 3, 4, 4, 4, 5, 5]);
  });

  it('does not take the tries of another file that fails later', async () => {
    expect(await writes([1, 0, 0, 0, 2, 0, 0], (day) => (day < 4 ? [GONE] : [GONE, { ...GONE, path: 'Other.docx' }]))).toEqual([1, 2, 3, 3, 4, 5, 6]);
  });
});

describe('the files a thread asks for no more', () => {
  const over = { attempts: 3, reason: '', asked: TODAY };

  it('are the ones refused for good, once the tries are over', () => {
    expect(spentFiles(undefined, [GONE, BUSY], over)).toEqual({ spent: ['Old.docx'] });
    expect(spentFiles(undefined, [GONE], undefined)).toEqual({ spent: ['Old.docx'] });
    expect(spentFiles(undefined, [GONE], { attempts: 1, reason: '' })).toEqual({});
    expect(spentFiles(['Old.docx'], [GONE], { attempts: 1, reason: '' })).toEqual({ spent: ['Old.docx'] });
  });

  it('are let go when they came, or when the refusal can pass now', () => {
    expect(spentFiles(['Old.docx'], [], undefined)).toEqual({});
    expect(spentFiles(['New.docx'], [BUSY], { attempts: 1, reason: '' })).toEqual({});
    expect(owedFile(undefined, [BUSY], TODAY, ['New.docx'])).toMatchObject({ attempts: 1 });
  });

  it('are read back from the state, and a thread of an older version has none', () => {
    expect(threadOf({ spent: ['Old.docx'] }).spent).toEqual(['Old.docx']);
    expect(threadOf({})).not.toHaveProperty('spent');
  });
});
