import { describe, expect, it } from 'bun:test';
import type { Chat } from '../domain/chat.ts';
import { pictureMarker } from '../domain/chat-message.ts';
import { NO_ACCESS_REASON } from '../domain/report.ts';
import { err } from '../domain/result.ts';
import { emptyTeamState, serializeTeamState } from '../domain/team-state.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import type { ChatReaderSeed } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createConvertFile } from './convert-file.ts';
import type { ChatReaderError } from './ports/chat-reader.ts';
import type { TeamReaderError } from './ports/team-reader.ts';
import { createWriteProblemFile } from './problem-file.ts';
import { createSyncChats } from './sync-chats.ts';
import type { SourceRun } from './sync-site.ts';
import { createSyncTeam } from './sync-team.ts';

// Two chats can have one name, so the rows of the problem file name a chat and a channel by its id too.
type Row = Readonly<Record<string, unknown>>;

const AT = '2026-11-17T09:00:02.123Z';
const [FIRST, SECOND] = ['19:aaa111@thread.v2', '19:bbb222@thread.v2'];
const REFUSED = { kind: 'permanent' as const, status: 403, message: 'Forbidden' };
const THROTTLED = { kind: 'throttled' as const, message: 'TooManyRequests' };
const IDS = ['chat_id', 'team_id', 'channel_id'];

const rowsOf = async (ran: SourceRun): Promise<ReadonlyArray<Row>> => {
  const files = createFilesFake();
  const path = await createWriteProblemFile({ files, logger: createLoggerFake(), kbRoot: 'kb' })({ startedAt: AT, dryRun: false, ran: [ran] });
  const text = files.written.get(path ?? '') ?? '';
  return text.split('\n').flatMap((line) => (line === '' ? [] : [JSON.parse(line) as Row]));
};

const chat = (id: string): Chat => ({ id, kind: 'group', topic: 'Budget review', members: ['Jane Doe'], lastMessageAt: '2026-11-13T09:00:00.0000000Z' });

const syncChats = async (seed: ChatReaderSeed, files: FilesFake = createFilesFake()): Promise<SourceRun> => {
  const [drive, logger, progress, clock] = [createDriveReaderFake(), createLoggerFake(), createProgressFake(), createClockFake('2026-11-14T01:00:00Z')];
  const convertFile = createConvertFile({ reader: drive, files, clock, logger, progress });
  const reader = createChatReaderFake({ chats: [chat(FIRST), chat(SECOND)], ...seed });
  const done = await createSyncChats({ reader, drive, files, clock, logger, progress, kbRoot: 'kb', timezone: 'UTC', convertFile })({
    dryRun: false,
    concurrency: 1,
    maxBytes: 1024,
    all: true,
  });
  if (!done.ok) throw new Error(done.error.message);
  return done.value;
};

const bothFail = (error: ChatReaderError): ChatReaderSeed => ({ failMessagesOf: { [FIRST]: error, [SECOND]: error } });

describe('the row of a full chat in the problem file', () => {
  it('gives the id of the chat when Teams refuses the person, so two chats with one name give two rows', async () => {
    const rows = await rowsOf(await syncChats(bothFail(REFUSED)));

    const row = {
      version: 1,
      run: AT,
      source_kind: 'chats',
      source: 'Chats',
      list: 'no-access',
      place: 'Budget review',
      day: null,
      item: 'Budget review',
      kind: 'accessDenied',
      message: NO_ACCESS_REASON,
      message_id: null,
      url: null,
    };
    expect(rows).toEqual([
      { ...row, chat_id: FIRST },
      { ...row, chat_id: SECOND },
    ]);
  });

  it('gives the id of the chat when its messages could not be read', async () => {
    const rows = await rowsOf(await syncChats(bothFail(THROTTLED)));

    expect(rows.map((row) => [row['list'], row['item'], row['chat_id']])).toEqual([
      ['failed', 'Budget review', FIRST],
      ['failed', 'Budget review', SECOND],
    ]);
  });

  it('gives the id of the chat in the run that gives up on what it still waits for, and not again in the next run', async () => {
    const shown = { id: 'm1', author: 'Jane Doe', sent: '2026-11-13T09:00:00.0000000Z', text: pictureMarker(0), files: [], pictures: 1, webUrl: '' };
    const seed: ChatReaderSeed = { messages: { [FIRST]: [shown], [SECOND]: [shown] }, failPicturesOf: ['m1'] };
    const files = createFilesFake();
    await syncChats(seed, files);
    await syncChats(seed, files);

    const rows = await rowsOf(await syncChats(seed, files));

    expect(rows.map((row) => [row['list'], row['item'], row['chat_id']])).toEqual([
      ['given-up', 'Budget review/2026-11-13: a picture of Jane Doe', FIRST],
      ['given-up', 'Budget review/2026-11-13: a picture of Jane Doe', SECOND],
    ]);
    expect(await rowsOf(await syncChats(seed, files))).toStrictEqual([]);
  });

  it('gives each chat only its own item when the run gives up on two', async () => {
    const shown = { sent: '2026-11-13T09:00:00.0000000Z', text: pictureMarker(0), files: [], pictures: 1, webUrl: '' };
    const messages = { [FIRST]: [{ ...shown, id: 'm1', author: 'Jane Doe' }], [SECOND]: [{ ...shown, id: 'm2', author: 'Alex Martin' }] };
    const seed: ChatReaderSeed = { messages, failPicturesOf: ['m1', 'm2'] };
    const files = createFilesFake();
    await syncChats(seed, files);
    await syncChats(seed, files);

    const rows = await rowsOf(await syncChats(seed, files));

    expect(rows.map((row) => [row['item'], row['chat_id']])).toEqual([
      ['Budget review/2026-11-13: a picture of Jane Doe', FIRST],
      ['Budget review/2026-11-13: a picture of Alex Martin', SECOND],
    ]);
  });
});

const teamRows = async (error: TeamReaderError, files: FilesFake = createFilesFake()): Promise<ReadonlyArray<Row>> => {
  const reader = { ...createTeamReaderFake({}), postsDelta: async () => err(error) };
  const [clock, logger, progress] = [createClockFake('2026-11-14T01:00:00Z'), createLoggerFake(), createProgressFake()];
  const syncTeam = createSyncTeam({ reader, files, clock, logger, progress, kbRoot: 'kb', timezone: 'UTC' });
  const done = await syncTeam({ team: { id: 'team-1', name: 'Northwind' }, channels: [{ id: 'channel-1', name: 'Planning' }], dryRun: false, concurrency: 1 });
  if (!done.ok) throw new Error(done.error.message);
  return rowsOf(done.value);
};

describe('the row of a full channel in the problem file', () => {
  it.each([
    ['no-access', REFUSED],
    ['failed', THROTTLED],
  ] as const)('gives the ids of the team and of the channel on a %s row', async (list, error: TeamReaderError) => {
    const rows = await teamRows(error);

    expect(rows.map((row) => [row['list'], row['item'], row['team_id'], row['channel_id'], 'chat_id' in row])).toEqual([[list, 'Planning', 'team-1', 'channel-1', false]]);
  });
});

describe('the team of a channel that Teams refuses', () => {
  it('is the one that the run reads, also when the folder holds the state of another team with the same name', async () => {
    const files = createFilesFake({ texts: { 'kb/Teams/Northwind/.sync-state.json': serializeTeamState(emptyTeamState('team-0', 'Northwind')) } });

    expect((await teamRows(REFUSED, files)).map((row) => row['team_id'])).toEqual(['team-1']);
  });
});

describe('the row of an item that is no full chat and no full channel', () => {
  it('has no field for an id of a chat, a team or a channel, and equal rows still go in one time', async () => {
    const entry = { path: 'Documents/Plan.docx', reason: 'write-failed: disk full' };
    const summary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 2, queued: 0 };
    const rows = await rowsOf({ id: 'site!contoso', kind: 'site', source: 'Espace Contoso', summary, notes: { skipped: [], failed: [entry, entry], givenUp: [], archived: [] } });

    expect(rows).toHaveLength(1);
    expect(IDS.filter((name) => name in (rows[0] ?? {}))).toStrictEqual([]);
  });
});
