import { describe, expect, it } from 'bun:test';
import { threadRef } from '../domain/group-thread.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { err } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { depsOf } from '../test-helpers/ask-again-sources.ts';
import type { Turn } from '../test-helpers/ask-again-sources.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { message } from '../test-helpers/thread-harness.ts';
import { createConvertAttachment } from './convert-attachment.ts';
import { createConvertFile } from './convert-file.ts';
import type { MailReaderError, ThreadReader } from './ports/mail-reader.ts';
import type { StepError } from './ports/step-error.ts';
import { createRenderThread } from './render-thread.ts';
import type { RenderThread } from './render-thread.ts';
import { createSyncGroup } from './sync-group.ts';
import { createSyncMailbox } from './sync-mailbox.ts';
import type { SourceRun } from './sync-site.ts';

const MAX_BYTES = 50 * 1024 * 1024;
const BUSY: MailReaderError = { kind: 'throttled', message: 'slow down' };
const PICTURE = { att: [{ path: 'image1.png', bytes: new Uint8Array([1, 2, 3]) }] };

// One part of an attachment that the source refuses, and the text its card has once the part came.
type Part = { readonly call: string; readonly name: string; readonly missing: string; readonly landed: string };

const PARTS: ReadonlyArray<Part> = [
  { call: 'attachmentMarkdown', name: 'Contract.pdf', missing: 'the text could not be read', landed: 'converted att' },
  { call: 'attachmentImages', name: 'Plan.docx', missing: 'the pictures could not be read', landed: '![image-01.png](./Plan.docx.media/image-01.png)' },
];

const seedOf = (turn: Turn, part: Pick<Part, 'call' | 'name'>, message_: MailMessage, conversation: string): MailReaderSeed => ({
  conversations: { [conversation]: [message_] },
  attachments: { [message_.id]: [{ id: 'att', name: part.name, contentType: '', size: 10, isInline: false }] },
  attachmentImages: PICTURE,
  failCalls: turn.refused ? { [part.call]: BUSY } : {},
});

// A source that refuses one read of the attachment and gives each other one, whichever read it is: the
// program asks for the same attachment more than one time.
const refusingRead = (reader: ThreadReader, nth: number): ThreadReader => {
  let reads = 0;
  const once = async <T>(read: () => Promise<Result<T, MailReaderError>>): Promise<Result<T, MailReaderError>> => {
    reads += 1;
    return reads === nth ? err(BUSY) : read();
  };
  return {
    ...reader,
    attachmentBytes: async (messageId, id) => once(() => reader.attachmentBytes(messageId, id)),
    attachmentMarkdown: async (messageId, id) => once(() => reader.attachmentMarkdown(messageId, id)),
    attachmentImages: async (messageId, id) => once(() => reader.attachmentImages(messageId, id)),
  };
};

const rendererOf = (turn: Turn, reader: ThreadReader, root: string): RenderThread => {
  const deps = depsOf(turn);
  const drive = createDriveReaderFake();
  return createRenderThread({
    ...deps,
    reader,
    drive,
    sourceName: 'Mailbox',
    mailboxRoot: root,
    convertAttachment: createConvertAttachment({ ...deps, reader, unpackArchive: drive.localArchive, convertLocal: drive.localMarkdown }),
    convertFile: createConvertFile({ ...deps, reader: drive }),
  });
};

type Route = { readonly name: string; readonly run: (turn: Turn, part: Part, nth?: number) => Promise<Result<SourceRun, StepError>> };

// Zero refuses no read by its number.
const readRefused = (turn: Turn, nth = 0): number => (turn.refused ? nth : 0);

const ROUTES: ReadonlyArray<Route> = [
  {
    name: 'a mail',
    run: (turn, part, nth) => {
      const mail = message({ conversationId: 'conv', hasAttachments: true });
      const reader = createMailReaderFake({
        ...seedOf(turn, part, mail, 'conv'),
        folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }],
        pages: [{ messages: turn.first ? [mail] : [], skipped: 0, deltaLink: 'cursor' }],
      });
      return createSyncMailbox({ ...depsOf(turn), reader, renderThread: rendererOf(turn, refusingRead(reader, readRefused(turn, nth)), 'kb/Mailbox') })({
        maxBytes: MAX_BYTES,
        concurrency: 1,
        dryRun: false,
      });
    },
  },
  {
    name: 'a group post',
    run: (turn, part, nth) => {
      const post = message({ conversationId: 'conv', hasAttachments: true });
      const threads = [{ id: 'conv', topic: 'Budget', lastDelivered: post.received, hasAttachments: true }];
      const reader = createGroupReaderFake({ threads: { g1: threads }, ...seedOf(turn, part, post, threadRef('g1', 'conv')) });
      const renderThreadFor = (): RenderThread => rendererOf(turn, refusingRead(reader, readRefused(turn, nth)), 'kb/Finance/Inbox');
      return createSyncGroup({ ...depsOf(turn), reader, renderThreadFor })({
        group: { id: 'g1', name: 'Finance', mail: 'finance@example.com' },
        maxBytes: MAX_BYTES,
        concurrency: 1,
        dryRun: false,
      });
    },
  },
];

const cardIn = (files: FilesFake, name: string): string => [...files.written].find(([path]) => path.endsWith(`/_attachments/${name}.md`))?.[1] ?? '';

// Each run in turn on one disk: `x` is refused, `o` is not, and each word is one day.
const runs = async (route: Route, part: Part, days: string, nth?: number): Promise<{ readonly done: ReadonlyArray<SourceRun>; readonly cards: ReadonlyArray<string> }> => {
  const files = createFilesFake();
  const done: SourceRun[] = [];
  const cards: string[] = [];
  for (const [at, day] of days.split(' ').entries()) {
    for (const [hour, mark] of [...day].entries()) {
      const run = await route.run({ files, now: `2026-09-${String(10 + at)}T${String(10 + hour)}:00:00Z`, refused: mark === 'x', first: done.length === 0 }, part, nth);
      if (!run.ok) throw new Error(run.error.message);
      done.push(run.value);
      cards.push(cardIn(files, part.name));
    }
  }
  return { done, cards };
};

const failures = (done: ReadonlyArray<SourceRun>): ReadonlyArray<number> => done.map((run) => run.summary.failed);

describe('an attachment that landed without a part of it', () => {
  for (const route of ROUTES) {
    for (const part of PARTS) {
      it(`${route.name}, ${part.missing}: is named and asked for again by the next run, which gets it`, async () => {
        const { done, cards } = await runs(route, part, 'xoo');

        expect(failures(done)).toEqual([1, 0, 0]);
        expect(done[0]?.notes.failed?.[0]?.reason).toBe(`${part.missing}: throttled: slow down`);
        expect(cards[0]).toContain(`Not all of it was read: ${part.missing}`);
        expect(cards[1]).toContain(part.landed);
        expect(cards[1]).not.toContain('Not all of it was read');
        expect(cards[2]).toBe(cards[1] ?? '');
      });

      it(`${route.name}, ${part.missing}: is asked for one time a day after three tries, and its card says so until it comes`, async () => {
        const { done, cards } = await runs(route, part, 'xxxx x o');

        expect(failures(done)).toEqual([1, 1, 1, 0, 1, 0]);
        expect(cards[4]).toContain(`Not all of it was read: ${part.missing}`);
        expect(cards[5]).toContain(part.landed);
      });
    }
  }
});

describe('an attachment of which one read alone is refused', () => {
  const NONE = { call: '', missing: '' };
  const KINDS: ReadonlyArray<Part> = [
    { ...NONE, name: 'Contract.pdf', landed: 'converted att' },
    { ...NONE, name: 'Budget.xlsx', landed: '![image-01.png](./Budget.xlsx.media/image-01.png)' },
    { ...NONE, name: 'Plan.docx', landed: '![image-01.png](./Plan.docx.media/image-01.png)' },
  ];
  for (const route of ROUTES) {
    for (const part of KINDS) {
      for (const nth of [1, 2, 3]) {
        it(`${route.name}, ${part.name}: read ${nth} refused is named, and the next run gets the whole file`, async () => {
          const { done, cards } = await runs(route, part, 'xo', nth);

          expect(failures(done)).toEqual([1, 0]);
          expect(cards[0]).toContain('throttled: slow down');
          expect(cards[0]).not.toContain('carries no text layer');
          expect(cards[1]).toContain(part.landed);
          expect(cards[1]).not.toContain('throttled: slow down');
        });
      }
    }
  }
});
