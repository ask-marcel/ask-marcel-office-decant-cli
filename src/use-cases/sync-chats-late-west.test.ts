import { describe, expect, it } from 'bun:test';
import type { ChatMessage } from '../domain/chat-message.ts';
import { pictureMarker } from '../domain/chat-message.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import type { ChatReaderSeed } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { createSyncChats } from './sync-chats.ts';
import type { SourceRun } from './sync-site.ts';

const ID = '19:aaa111@thread.v2';
const FOLDER = 'kb/Chats/Budget review';

// Bogota is five hours behind UTC the whole year: its day opens at 05:00 UTC.
const WEST = 'America/Bogota';

const message = (id: string, sent: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  author: 'Jane Doe',
  sent: `${sent}:00.0000000Z`,
  text: `message ${id}`,
  files: [],
  pictures: 0,
  webUrl: '',
  ...over,
});

const holding = (messages: ReadonlyArray<ChatMessage>, over: ChatReaderSeed = {}): ChatReaderSeed => ({
  chats: [{ id: ID, kind: 'group', topic: 'Budget review', members: ['Jane Doe'], lastMessageAt: messages.at(-1)?.sent ?? '' }],
  messages: { [ID]: messages },
  ...over,
});

const run = async (files: FilesFake, seed: ChatReaderSeed, since?: string): Promise<{ readonly run: SourceRun; readonly days: ReadonlyArray<string> }> => {
  const reader = createChatReaderFake(seed);
  const parts = { files, clock: createClockFake('2026-11-14T15:00:00Z'), logger: createLoggerFake(), progress: createProgressFake() };
  const drive = createDriveReaderFake();
  const syncChats = createSyncChats({ ...parts, reader, drive, kbRoot: 'kb', timezone: WEST, convertFile: createConvertFile({ ...parts, reader: drive }) });
  const done = await syncChats({ dryRun: false, concurrency: 1, maxBytes: 1024, all: true, since });
  if (!done.ok) throw new Error(done.error.message);
  return { run: done.value, days: reader.days.map((asked) => asked.slice(ID.length + 1)) };
};

const noteOf = (files: FilesFake, day: string): string => files.written.get(`${FOLDER}/${day}.md`) ?? '';

const D10 = message('m10', '2026-11-10T15:00');
const D11 = message('m11', '2026-11-11T15:00');
const D12 = message('m12', '2026-11-12T15:00');
const D13 = message('m13', '2026-11-13T15:00');
const NEW = message('new', '2026-11-13T16:00');

describe('a late message in a zone west of UTC', () => {
  // The read starts at 19:00 on 11 November here, and the late message has the time 20:00 that day.
  const LATE = message('late', '2026-11-12T01:00');

  it('is filed under its local day, which is the day before the first day of the read, and that note stays whole', async () => {
    const files = createFilesFake();
    await run(files, holding([D10, D11, D12, D13]));

    const { days } = await run(files, holding([D10, D11, LATE, D12, D13, NEW]));

    expect(days).toEqual(['2026-11-12', '2026-11-10']);
    expect(noteOf(files, '2026-11-11')).toContain('message m11');
    expect(noteOf(files, '2026-11-11')).toContain('message late');
    expect(noteOf(files, '2026-11-12')).toContain('message m12');
    expect(noteOf(files, '2026-11-13')).toContain('message new');
  });

  it('has the chat read from the earliest late day, when the first day of the read has one too', async () => {
    const files = createFilesFake();
    await run(files, holding([D10, D11, D12, D13]));

    const { days } = await run(files, holding([D10, D11, LATE, D12, message('late2', '2026-11-12T17:00'), D13, NEW]));

    expect(days).toEqual(['2026-11-12', '2026-11-10']);
    expect(noteOf(files, '2026-11-11')).toContain('message late');
    expect(noteOf(files, '2026-11-12')).toContain('message late2');
  });

  it('on the kept day is filed too, and so is the late message of the next day', async () => {
    const files = createFilesFake();
    await run(files, holding([D11, D12, D13]), '2026-11-11');

    const { days } = await run(files, holding([D11, LATE, D12, message('late2', '2026-11-12T17:00'), D13, NEW]), '2026-11-11');

    expect(days).toEqual(['2026-11-12', '2026-11-10']);
    expect(noteOf(files, '2026-11-11')).toContain('message late');
    expect(noteOf(files, '2026-11-12')).toContain('message late2');
  });

  it('costs no second read when no message is late', async () => {
    const files = createFilesFake();
    const EVENING = message('evening', '2026-11-12T01:00');
    await run(files, holding([D10, D11, EVENING, D12, D13]));

    expect((await run(files, holding([D10, D11, EVENING, D12, D13, NEW]))).days).toEqual(['2026-11-12']);
  });
});

describe('a picture that failed in a chat that is then refused', () => {
  const SHOWN = message('m13', '2026-11-13T15:00', { text: pictureMarker(0), pictures: 1 });
  const LOST = holding([SHOWN], { failPicturesOf: ['m13'] });
  const REFUSED = holding([SHOWN], { failMessagesOf: { [ID]: { kind: 'throttled', message: 'TooManyRequests' } } });

  it('keeps the tries it had: after two of them, however many runs are refused, the next one is the last', async () => {
    const files = createFilesFake();
    await run(files, LOST);
    await run(files, LOST);
    await run(files, REFUSED);
    await run(files, REFUSED);

    expect((await run(files, LOST)).run.notes.gaveUp).toHaveLength(1);
  });

  it('starts over with a new last message', async () => {
    const files = createFilesFake();
    await run(files, LOST);
    await run(files, LOST);
    const NEXT = holding([SHOWN, NEW], { failPicturesOf: ['m13'] });
    await run(files, { ...NEXT, failMessagesOf: { [ID]: { kind: 'throttled', message: 'TooManyRequests' } } });

    expect((await run(files, NEXT)).run.notes.gaveUp).toBeUndefined();
  });

  it('is asked for on each run while the chat is refused, also when it was out of tries', async () => {
    const files = createFilesFake();
    for (let tried = 0; tried < 3; tried += 1) await run(files, LOST);
    const NEXT = holding([SHOWN, NEW], { failPicturesOf: ['m13'] });
    const REFUSED_NEXT = { ...NEXT, failMessagesOf: { [ID]: { kind: 'throttled' as const, message: 'TooManyRequests' } } };
    for (let tried = 0; tried < 4; tried += 1) expect((await run(files, REFUSED_NEXT)).run.summary.failed).toBe(1);

    await run(files, holding([SHOWN, NEW], { pictures: { m13: [{ path: 'media/image1.png', bytes: new Uint8Array([1]) }] } }));

    expect(noteOf(files, '2026-11-13')).toContain('message new');
    expect(noteOf(files, '2026-11-13')).toContain('_inline/m13-1.png');
  });
});
