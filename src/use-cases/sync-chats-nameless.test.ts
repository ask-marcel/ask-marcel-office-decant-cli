import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { Chat } from '../domain/chat.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncChats } from './sync-chats.ts';

const ID = '19:aaa111@thread.v2';
const OLD_DAY = 'kb/Chats/Li Wei/2026-11-12.md';
const NEW_DAY = 'kb/Chats/Li Wei/2026-11-13.md';

const message = (id: string, sent: string): ChatMessage => ({ id, author: 'Li Wei', sent, text: `message ${id}`, files: [], pictures: 0, webUrl: '', mine: false });
const OLD = message('m1', '2026-11-12T09:00:00Z');

// The disk of a run that said nothing of the member without a name, as version 0.3.0 left it.
type Ran = { readonly rows: ReadonlyArray<Change>; readonly reads: ReadonlyArray<string>; readonly notes: ReadonlyArray<string> };
type Scene = { readonly files: FilesFake; readonly run: (messages: ReadonlyArray<ChatMessage>, over?: Partial<Chat>) => Promise<Ran> };
const scene = (): Scene => {
  const files = createFilesFake();
  const run = async (messages: ReadonlyArray<ChatMessage>, over: Partial<Chat> = {}): Promise<Ran> => {
    const [clock, logger, drive, progress] = [createClockFake('2026-11-14T01:00:00Z'), createLoggerFake(), createDriveReaderFake(), createProgressFake()];
    const chat: Chat = { id: ID, kind: 'group', topic: '', members: ['Li Wei'], lastMessageAt: messages.at(-1)?.sent ?? '', ...over };
    const reader = createChatReaderFake({ chats: [chat], messages: { [ID]: messages } });
    const rows: Change[] = [];
    const before = files.writeLog.length;
    const convertFile = createConvertFile({ reader: drive, files, clock, logger, progress });
    const syncChats = createSyncChats({ reader, drive, files, clock, logger, progress, kbRoot: 'kb', timezone: 'UTC', convertFile });
    const recordChanges = async (more: ReadonlyArray<Change>): Promise<Result<void, StepError>> => {
      rows.push(...more);
      return ok(undefined);
    };
    await syncChats({ dryRun: false, concurrency: 1, maxBytes: 1024, all: true, recordChanges });
    return { rows, reads: reader.calls.filter((call) => call !== 'listChats'), notes: files.writeLog.slice(before).filter((path) => path === OLD_DAY || path === NEW_DAY) };
  };
  return { files, run };
};

describe('a chat with a member who has no name', () => {
  it('is not read or written again only because that member is listed now', async () => {
    const { run } = scene();
    await run([OLD]);

    for (const nameless of [['u-2'], ['u-2'], ['u-2', 'u-3']]) expect(await run([OLD], { nameless })).toEqual({ rows: [], reads: [], notes: [] });
  });

  it('lists that member in the note of a new day, and leaves the note of the day before as it is', async () => {
    const { files, run } = scene();
    await run([OLD]);
    const { rows, notes } = await run([OLD, message('m2', '2026-11-13T09:00:00Z')], { nameless: ['u-2'] });

    expect(notes).toEqual([NEW_DAY]);
    expect(rows.map(({ kind, key }) => [kind, key])).toEqual([['added', `${ID}/2026-11-13`]]);
    expect(files.written.get(NEW_DAY)).toContain('u-2');
    expect(files.written.get(OLD_DAY)).not.toContain('u-2');
  });
});
