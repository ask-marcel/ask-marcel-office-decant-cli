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
const STATE = 'kb/Chats/.sync-state.json';
const SINCE = '2026-11-13';

// Tokyo is nine hours ahead of UTC: the kept day opens there at 09:00, when the local day is half gone.
const EAST = 'Asia/Tokyo';
// Bogota is five hours behind: the kept day opens there at 19:00 of the local day before.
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

type Asked = { readonly since?: string; readonly zone?: string; readonly seed?: ChatReaderSeed };

const run = async (
  files: FilesFake,
  messages: ReadonlyArray<ChatMessage>,
  { since = SINCE, zone = 'UTC', seed = {} }: Asked = {}
): Promise<{ readonly run: SourceRun; readonly days: ReadonlyArray<string> }> => {
  const reader = createChatReaderFake({
    chats: [{ id: ID, kind: 'group', topic: 'Budget review', members: ['Jane Doe'], lastMessageAt: messages.at(-1)?.sent ?? '' }],
    messages: { [ID]: messages },
    ...seed,
  });
  const parts = { files, clock: createClockFake('2026-11-14T15:00:00Z'), logger: createLoggerFake(), progress: createProgressFake() };
  const drive = createDriveReaderFake();
  const syncChats = createSyncChats({ ...parts, reader, drive, kbRoot: 'kb', timezone: zone, convertFile: createConvertFile({ ...parts, reader: drive }) });
  const done = await syncChats({ dryRun: false, concurrency: 1, maxBytes: 1024, all: true, since });
  if (!done.ok) throw new Error(done.error.message);
  return { run: done.value, days: reader.days.map((asked) => asked.slice(ID.length + 1)) };
};

const noteOf = (files: FilesFake, day: string): string => files.written.get(`${FOLDER}/${day}.md`) ?? '';

const notesOf = (files: FilesFake): ReadonlyArray<string> => [...files.written.keys()].filter((path) => path.startsWith(FOLDER) && !path.endsWith('_index.md'));

const MORNING = message('morning', '2026-11-13T09:00');
const AFTERNOON = message('afternoon', '2026-11-13T15:00');
const BEFORE = message('before', '2026-11-12T15:00');

describe('the first day that a knowledge base keeps', () => {
  it('gets a message of the afternoon after a run in the morning, and no message from before that day', async () => {
    const files = createFilesFake();
    await run(files, [BEFORE, MORNING]);

    const { days } = await run(files, [BEFORE, MORNING, AFTERNOON]);

    expect(days).toEqual(['2026-11-13', '2026-11-12']);
    expect(noteOf(files, SINCE)).toContain('message morning');
    expect(noteOf(files, SINCE)).toContain('message afternoon');
    expect(notesOf(files)).toEqual([`${FOLDER}/${SINCE}.md`]);
  });

  it('gets its picture in the next run when the source refused it one time', async () => {
    const files = createFilesFake();
    const shown = message('shown', '2026-11-13T09:00', { text: pictureMarker(0), pictures: 1 });
    await run(files, [shown], { seed: { failPicturesOf: ['shown'] } });

    await run(files, [shown], { seed: { pictures: { shown: [{ path: 'media/image1.png', bytes: new Uint8Array([1]) }] } } });

    expect(noteOf(files, SINCE)).toContain('_inline/shown-1.png');
  });

  it('gets its picture also when a day before it waits for one that no run reads again', async () => {
    const files = createFilesFake();
    const shown = (id: string, sent: string): ChatMessage => message(id, sent, { text: pictureMarker(0), pictures: 1 });
    const both = [shown('old', '2026-11-10T09:00'), shown('shown', '2026-11-13T09:00')];
    await run(files, both, { since: '2026-11-01', seed: { failPicturesOf: ['old', 'shown'] } });

    await run(files, both, { seed: { pictures: { shown: [{ path: 'media/image1.png', bytes: new Uint8Array([1]) }] } } });

    expect(noteOf(files, SINCE)).toContain('_inline/shown-1.png');
  });

  it('gets its picture also when a later day has its note already', async () => {
    const files = createFilesFake();
    const both = [message('shown', '2026-11-13T09:00', { text: pictureMarker(0), pictures: 1 }), message('next', '2026-11-14T09:00')];
    await run(files, both, { seed: { failPicturesOf: ['shown'] } });

    await run(files, [...both, message('later', '2026-11-14T10:00')], { seed: { pictures: { shown: [{ path: 'media/image1.png', bytes: new Uint8Array([1]) }] } } });

    expect(noteOf(files, SINCE)).toContain('_inline/shown-1.png');
  });

  it('loses a message that was deleted, and goes when none is left', async () => {
    const files = createFilesFake();
    await run(files, [MORNING, AFTERNOON]);
    await run(files, [MORNING]);

    expect(noteOf(files, SINCE)).not.toContain('message afternoon');

    const { run: last } = await run(files, [BEFORE]);

    expect(last.summary.archived).toBe(1);
    expect(notesOf(files)).toStrictEqual([]);
  });

  it('stays without the hours before it east of UTC, where it opens in the middle of the local day', async () => {
    const files = createFilesFake();
    const early = message('early', '2026-11-12T20:00');
    await run(files, [early, message('ten', '2026-11-13T01:00')], { zone: EAST });

    await run(files, [early, message('ten', '2026-11-13T01:00'), message('noon', '2026-11-13T03:00')], { zone: EAST });

    expect(noteOf(files, SINCE)).toContain('message noon');
    expect(noteOf(files, SINCE)).not.toContain('message early');
  });

  it('gets a late message west of UTC under the local day before it, with nothing from before the kept day', async () => {
    const files = createFilesFake();
    const noon = message('noon', '2026-11-12T17:00');
    const evening = message('evening', '2026-11-13T01:00');
    await run(files, [noon, evening], { zone: WEST });

    await run(files, [noon, evening, message('night', '2026-11-13T02:00')], { zone: WEST });

    expect(noteOf(files, '2026-11-12')).toContain('message evening');
    expect(noteOf(files, '2026-11-12')).toContain('message night');
    expect(noteOf(files, '2026-11-12')).not.toContain('message noon');
  });

  it('keeps the hours it has from an earlier first day, when a message comes after the first day moved onto it', async () => {
    const files = createFilesFake();
    const early = message('early', '2026-11-12T20:00');
    const ten = message('ten', '2026-11-13T01:00');
    await run(files, [early, ten], { zone: EAST, since: '2026-11-01' });

    await run(files, [early, ten, message('noon', '2026-11-13T03:00')], { zone: EAST });

    for (const id of ['early', 'ten', 'noon']) expect(noteOf(files, SINCE)).toContain(`message ${id}`);
  });

  // An old state does not say which messages a day holds, so nothing of that day is taken out of its note.
  it('keeps the hours it has also when the state does not say which messages it holds', async () => {
    const files = createFilesFake();
    const both = [message('early', '2026-11-12T20:00'), message('ten', '2026-11-13T01:00')];
    await run(files, both, { zone: EAST, since: '2026-11-01' });
    const saved = files.written.get(STATE) ?? '';
    files.written.set(STATE, saved.replaceAll('"ids"', '"unknown"'));

    await run(files, [...both, message('noon', '2026-11-13T03:00')], { zone: EAST });

    expect(saved).toContain('"ids"');
    for (const id of ['early', 'ten', 'noon']) expect(noteOf(files, SINCE)).toContain(`message ${id}`);
  });

  it('costs nothing for a chat with no news, and one read for a chat that has a later day', async () => {
    const files = createFilesFake();
    const next = message('next', '2026-11-14T09:00');
    await run(files, [MORNING]);

    expect((await run(files, [MORNING])).days).toStrictEqual([]);

    await run(files, [MORNING, next]);

    expect((await run(files, [MORNING, next, message('later', '2026-11-14T10:00')])).days).toEqual([SINCE]);
  });

  it('gets no message from before it when the zone changes or the first day moves on', async () => {
    const files = createFilesFake();
    const early = message('early', '2026-11-12T20:00');
    const next = message('next', '2026-11-14T09:00');
    await run(files, [early, MORNING], { zone: WEST });
    await run(files, [early, MORNING, AFTERNOON], { zone: EAST });
    await run(files, [early, MORNING, AFTERNOON, next], { zone: EAST, since: '2026-11-14' });

    const notes = notesOf(files).map((path) => files.written.get(path) ?? '');
    for (const id of ['morning', 'afternoon', 'next']) expect(notes.filter((note) => note.includes(`message ${id}`))).toHaveLength(1);
    expect(notes.filter((note) => note.includes('message early'))).toStrictEqual([]);
  });

  it('has a chat that went quiet long before it read one time only', async () => {
    const files = createFilesFake();
    await run(files, [message('old', '2026-10-01T09:00')], { since: '2026-09-01' });

    const { days } = await run(files, [message('old', '2026-10-01T09:00'), MORNING]);

    expect(days).toEqual([SINCE]);
    expect(noteOf(files, '2026-10-01')).toContain('message old');
  });
});
