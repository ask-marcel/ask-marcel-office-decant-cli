import { describe, expect, it } from 'bun:test';
import type { MailFolder } from '../src/domain/mail-folder.ts';
import type { MailMessage } from '../src/domain/mail-message.ts';
import type { MessageRecord } from '../src/domain/message-record.ts';
import { ok } from '../src/domain/result.ts';
import { dayIn } from '../src/domain/zoned-day.ts';
import { createClockFake } from '../src/test-helpers/clock-fake.ts';
import { createFilesFake } from '../src/test-helpers/files-fake.ts';
import type { FilesFake } from '../src/test-helpers/files-fake.ts';
import { createLoggerFake } from '../src/test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../src/test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../src/test-helpers/progress-fake.ts';
import { createPruneDiskFake } from '../src/test-helpers/prune-disk-fake.ts';
import { createPrune } from '../src/use-cases/prune.ts';
import { createSyncMailbox } from '../src/use-cases/sync-mailbox.ts';

const HOUR = 3_600_000;
const START = Date.parse('2026-01-01T00:00:00Z');
const inbox: MailFolder = { id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 };

const mailAt = (id: string, received: string): MailMessage => ({
  id,
  conversationId: `conv-${id}`,
  subject: `Thread ${id}`,
  received,
  hasAttachments: false,
  to: [],
  isDeleted: false,
  folderId: inbox.id,
  flag: 'notFlagged',
  importance: 'normal',
  categories: [],
});

const recordOf = (id: string, received: string): MessageRecord => ({
  id,
  received,
  subject: `Thread ${id}`,
  to: [],
  cc: [],
  folder: 'Inbox',
  folderId: inbox.id,
  flag: 'notFlagged',
  importance: 'normal',
  categories: [],
  draft: false,
  internetMessageId: '',
  preview: '',
  attachments: [],
  linked: [],
});

// One hourly update: the mail that arrived in the hour, then a prune of 7 days.
const hour = async (files: FilesFake, at: string, arrived: ReadonlyArray<MailMessage>): Promise<void> => {
  const clock = createClockFake(at);
  await createSyncMailbox({
    reader: createMailReaderFake({ folders: [inbox], pages: [{ messages: arrived, skipped: 0, deltaLink: `cursor-${at}` }] }),
    files,
    clock,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    renderThread: async (input) => {
      const message = arrived.find((one) => input.conversationIds.includes(one.conversationId));
      const folder = `${message?.received.slice(0, 10) ?? ''}-${input.threadId}`;
      const file = `threads/${folder}/note.md`;
      const pdf = `kb/Mailbox/threads/${folder}/_attachments/Report.pdf`;
      await files.writeText(`kb/Mailbox/${file}`, `# ${input.threadId}\n${'text '.repeat(200)}`);
      await files.writeText(pdf, 'pdf '.repeat(500));
      const messages = message === undefined ? [] : [recordOf(message.id, message.received)];
      const record = {
        folder,
        conversationIds: input.conversationIds,
        file,
        messageIds: messages.map((one) => one.id),
        lastMessage: message?.received ?? '',
        attachments: [pdf],
        inlineImages: [],
        files: [pdf],
        messages,
      };
      return ok({ kind: 'rendered' as const, thread: { record, linked: {}, attachments: {}, filesSkipped: [], filesFailed: [] } });
    },
  })({ maxBytes: 1024, concurrency: 1, dryRun: false });
  await createPrune({
    files,
    disk: createPruneDiskFake(files),
    logger: createLoggerFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => dayIn(at, 'UTC'),
    sources: async () => ok([]),
    owesDelete: async () => undefined,
  })({ days: 7, dryRun: false, skip: [], keepFolders: [], keepList: new Set() });
};

const sizeOf = (files: FilesFake): { readonly files: number; readonly bytes: number } => ({
  files: files.written.size,
  bytes: [...files.written.values()].reduce((total, text) => total + text.length, 0),
});

// Outside src/ on purpose: CI runs it with every other test, and the mutation runs, which run src/ once
// for each mutant, do not pay its two minutes each time.
describe('six months of hourly updates with a prune number', () => {
  it('the store stops growing: after month six it holds what it held after month one, within one day of mail', async () => {
    const files = createFilesFake();
    const sizes: Array<{ readonly files: number; readonly bytes: number }> = [];
    let oneDay = 0;
    for (let at = 0; at < 182 * 24; at += 1) {
      const now = new Date(START + at * HOUR).toISOString();
      // Four new threads a day, one every six hours.
      const arrived = at % 6 === 0 ? [mailAt(`m${at}`, now)] : [];
      await hour(files, now, arrived);
      if (at === 24) oneDay = sizeOf(files).bytes;
      if ((at + 1) % (30 * 24) === 0) sizes.push(sizeOf(files));
    }
    const final = sizeOf(files);
    const first = sizes[0] ?? final;

    expect(final.files).toBeLessThanOrEqual(first.files + 8);
    expect(final.bytes).toBeLessThanOrEqual(first.bytes + oneDay);
    expect(final.files).toBeGreaterThan(20);
    // About 5 seconds on GitHub; a loaded two-core machine needed 390. The limit only stops a run that hangs.
  }, 900_000);
});
