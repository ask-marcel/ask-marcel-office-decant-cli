import { describe, expect, it } from 'bun:test';
import type { ChatMessage } from '../domain/chat-message.ts';
import { dayHash, dayIds } from '../domain/chat-state.ts';
import type { DayRecord } from '../domain/chat-state.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { writeDay } from './chat-day.ts';
import type { DayDone } from './chat-day.ts';
import { createConvertFile } from './convert-file.ts';
import { putBack, setAside } from './put-aside.ts';

const NOTE = 'kb/OneDrive/Jane Doe/Documents/Notes.md.md';
const at = (folder: string, path = NOTE): string => path.replace('kb/', `kb/_archive/${folder}/`);
const TODAY = createClockFake('2026-12-24T08:00:00Z');
const LAST_RUN = '2026-12-22T21:00:00Z';

const diskWith = (texts: Readonly<Record<string, string>>, folders: ReadonlyArray<string>): FilesFake => createFilesFake({ texts, directories: { 'kb/_archive': folders } });

describe('a note that a stopped run put under the archive and did not write again', () => {
  it('is found there by the next run, which moves nothing', async () => {
    const files = diskWith({ [at('2026-12-23')]: 'before' }, ['2026-12-23']);

    expect(await setAside({ files, clock: TODAY, kbRoot: 'kb', lastRun: LAST_RUN }, [NOTE])).toStrictEqual({ moved: [{ from: NOTE, to: at('2026-12-23') }], failed: [] });
    expect(files.moves).toStrictEqual([]);
  });

  it('is the newest of its copies, by the day and then by the number of the folder', async () => {
    const folders = ['2026-12-23-2', '2026-12-22-3', '2026-12-23', '2026-12-23-10', '2026-12-24', 'other'];
    const texts = Object.fromEntries(folders.filter((folder) => folder !== '2026-12-24').map((folder) => [at(folder), folder]));

    const aside = await setAside({ files: diskWith(texts, folders), clock: TODAY, kbRoot: 'kb', lastRun: LAST_RUN }, [NOTE]);

    expect(aside.moved).toEqual([{ from: NOTE, to: at('2026-12-23-10') }]);
  });

  it('counts from the day of the last save, and not when it is older or nothing was saved', async () => {
    const files = diskWith({ [at('2026-12-22')]: 'before' }, ['2026-12-22']);
    const found = async (lastRun: string): Promise<ReadonlyArray<string>> => (await setAside({ files, clock: TODAY, kbRoot: 'kb', lastRun }, [NOTE])).moved.map((move) => move.to);

    expect(await found('2026-12-22T23:59:59.999Z')).toEqual([at('2026-12-22')]);
    expect(await found('2026-12-23T00:00:00.000Z')).toStrictEqual([]);
    expect(await found('')).toStrictEqual([]);
  });

  it('goes back to its place when the new version does not come', async () => {
    const files = diskWith({ [at('2026-12-23')]: 'before' }, ['2026-12-23']);

    await putBack({ files }, await setAside({ files, clock: TODAY, kbRoot: 'kb', lastRun: LAST_RUN }, [NOTE]));

    expect(files.written.get(NOTE)).toBe('before');
  });

  it('is not looked for while a file is at its place, and one that has no copy stays named', async () => {
    const stuck = createFilesFake({
      texts: { [NOTE]: 'now', [at('2026-12-23')]: 'before' },
      directories: { 'kb/_archive': ['2026-12-23'] },
      failMoveWith: { kind: 'write-failed', path: NOTE, message: 'EBUSY' },
    });
    const gone = diskWith({}, ['2026-12-23']);

    expect((await setAside({ files: stuck, clock: TODAY, kbRoot: 'kb', lastRun: LAST_RUN }, [NOTE])).failed.map((missed) => missed.path)).toEqual([NOTE]);
    expect((await setAside({ files: gone, clock: TODAY, kbRoot: 'kb', lastRun: LAST_RUN }, [NOTE])).failed.map((missed) => missed.path)).toEqual([NOTE]);
  });
});

const DAY = 'kb/Chats/Budget review/2026-12-22.md';
const message = (id: string): ChatMessage => ({ id, author: 'Jane Doe', sent: `2026-12-22T0${id}:00:00Z`, text: `message ${id}`, files: [], pictures: 0, webUrl: '', mine: false });

const writeChatDay = async (files: FilesFake, before: DayRecord, messages: ReadonlyArray<ChatMessage>): Promise<DayDone> => {
  const drive = createDriveReaderFake();
  const shared = { files, clock: TODAY, logger: createLoggerFake(), progress: createProgressFake() };
  return writeDay(
    { ...shared, reader: createChatReaderFake(), drive, convertFile: createConvertFile({ reader: drive, ...shared }), kbRoot: 'kb', timezone: 'UTC', lastRun: LAST_RUN },
    { chatId: 'c1', name: 'Budget review', kind: 'group', members: [], root: 'kb/Chats/Budget review', maxBytes: 1024 },
    { day: '2026-12-22', messages },
    before
  );
};

const recordOf = (messages: ReadonlyArray<ChatMessage>): DayRecord => ({ file: DAY, hash: dayHash(messages), messages: messages.length, ids: dayIds(messages) });

describe('a day of a chat that a stopped run wrote and did not record', () => {
  it('says where the version before it is', async () => {
    const files = diskWith({ [DAY]: 'one message' }, ['2026-12-24']);
    const stopped = await writeChatDay(files, recordOf([message('1')]), [message('1'), message('2')]);

    const next = await writeChatDay(files, recordOf([message('1')]), [message('1'), message('2')]);

    expect(stopped.archived).toBe(at('2026-12-24', DAY));
    expect(next.unchanged).toBe(true);
    expect(next.archived).toBe(at('2026-12-24', DAY));
  });

  it('names no older version when its messages are the recorded ones', async () => {
    const files = diskWith({ [DAY]: 'one message' }, ['2026-12-24']);
    await writeChatDay(files, recordOf([message('1')]), [message('1'), message('2')]);

    const next = await writeChatDay(files, recordOf([message('1'), message('2')]), [message('1'), message('2')]);

    expect(next.unchanged).toBe(true);
    expect(next.archived).toBeUndefined();
  });
});
