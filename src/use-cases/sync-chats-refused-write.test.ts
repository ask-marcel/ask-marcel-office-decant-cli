import { describe, expect, it } from 'bun:test';
import type { ChatMessage } from '../domain/chat-message.ts';
import { parseChatsState, serializeChatsState } from '../domain/chat-state.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { chatsPrunes } from './prune-chats.ts';
import { createSyncChats } from './sync-chats.ts';
import type { SourceRun } from './sync-site.ts';

const ID = '19:aaa111@thread.v2';
const FOLDER = 'kb/Chats/Budget review';
const STATE = 'kb/Chats/.sync-state.json';

const message = (id: string, sent: string): ChatMessage => ({
  id,
  author: 'Jane Doe',
  sent: `${sent}:00.0000000Z`,
  text: `message ${id}`,
  files: [],
  pictures: 0,
  webUrl: '',
});

type Copy = Readonly<Record<string, string>>;
type Asked = { readonly refused?: string; readonly since?: string; readonly at?: string; readonly noPictureOf?: string };
type Ran = { readonly copy: Copy; readonly run: SourceRun; readonly days: ReadonlyArray<string> };

// One run over the copy that the run before left. `refused` is the note that the disk does not take.
const run = async (copy: Copy, messages: ReadonlyArray<ChatMessage>, { refused, since, noPictureOf, at = '2026-11-14T15:00:00Z' }: Asked = {}): Promise<Ran> => {
  const files = createFilesFake({ texts: copy, ...(refused === undefined ? {} : { failWritesMatching: `${refused}.md` }) });
  const reader = createChatReaderFake({
    chats: [{ id: ID, kind: 'group', topic: 'Budget review', members: ['Jane Doe'], lastMessageAt: messages.at(-1)?.sent ?? '' }],
    messages: { [ID]: messages },
    ...(noPictureOf === undefined ? {} : { failPicturesOf: [noPictureOf] }),
  });
  const parts = { files, clock: createClockFake(at), logger: createLoggerFake(), progress: createProgressFake() };
  const drive = createDriveReaderFake();
  const syncChats = createSyncChats({ ...parts, reader, drive, kbRoot: 'kb', timezone: 'UTC', convertFile: createConvertFile({ ...parts, reader: drive }) });
  const done = await syncChats({ dryRun: false, concurrency: 1, maxBytes: 1024, all: true, ...(since === undefined ? {} : { since }) });
  if (!done.ok) throw new Error(done.error.message);
  return { copy: { ...copy, ...Object.fromEntries(files.written) }, run: done.value, days: reader.days.map((asked) => asked.slice(ID.length + 1)) };
};

const noteOf = (copy: Copy, day: string): string => copy[`${FOLDER}/${day}.md`] ?? '';

const MONDAY = message('monday', '2026-11-09T09:00');
const TUESDAY = message('tuesday', '2026-11-10T09:00');
const FRIDAY = message('friday', '2026-11-13T09:00');

describe('a day of a chat whose note the disk refused', () => {
  it('is written by the next run, also when a later day has its note already', async () => {
    const first = await run({}, [MONDAY, TUESDAY, FRIDAY], { refused: '2026-11-10' });
    const next = await run(first.copy, [MONDAY, TUESDAY, FRIDAY]);

    expect(noteOf(first.copy, '2026-11-13')).toContain('message friday');
    expect(noteOf(next.copy, '2026-11-10')).toContain('message tuesday');
    expect(next.days).toEqual(['2026-11-09']);
  });

  it('is a failure of each run until it is written, and of none after it', async () => {
    const all = [MONDAY, TUESDAY, FRIDAY];
    const first = await run({}, all, { refused: '2026-11-10' });
    const second = await run(first.copy, all, { refused: '2026-11-10' });
    const third = await run(second.copy, all);
    const last = await run(third.copy, all);

    expect([first, second].map((one) => one.run.notes.failed.map(({ path }) => path))).toEqual([['Budget review/2026-11-10'], ['Budget review/2026-11-10']]);
    expect([third, last].map((one) => one.run.summary.failed)).toEqual([0, 0]);
    expect(last.days).toStrictEqual([]);
  });

  it('gets its new message when it had a note before', async () => {
    const late = message('late', '2026-11-10T15:00');
    const first = await run({}, [MONDAY, TUESDAY]);
    const second = await run(first.copy, [MONDAY, TUESDAY, late, FRIDAY], { refused: '2026-11-10' });
    const third = await run(second.copy, [MONDAY, TUESDAY, late, FRIDAY]);

    expect(noteOf(second.copy, '2026-11-10')).not.toContain('message late');
    expect(noteOf(third.copy, '2026-11-10')).toContain('message late');
  });

  it('gets an edit also when it is the first kept day, of which the read holds only a part', async () => {
    const edited = { ...TUESDAY, text: 'message edited' };
    const since = '2026-11-10';
    const first = await run({}, [TUESDAY], { since });
    const second = await run(first.copy, [edited, FRIDAY], { since, refused: '2026-11-10' });
    const third = await run(second.copy, [edited, FRIDAY], { since });

    expect(noteOf(second.copy, '2026-11-13')).toContain('message friday');
    expect(noteOf(third.copy, '2026-11-10')).toContain('message edited');
  });

  it('is written also when it is refused in a run that has a new message', async () => {
    const saturday = message('saturday', '2026-11-14T09:00');
    const first = await run({}, [MONDAY, TUESDAY, FRIDAY], { refused: '2026-11-10' });
    const second = await run(first.copy, [MONDAY, TUESDAY, FRIDAY, saturday], { refused: '2026-11-10' });
    const third = await run(second.copy, [MONDAY, TUESDAY, FRIDAY, saturday]);

    expect(noteOf(second.copy, '2026-11-14')).toContain('message saturday');
    expect(noteOf(third.copy, '2026-11-10')).toContain('message tuesday');
  });

  it('is asked for once a day after three runs, and is written when the disk takes it', async () => {
    const all = [MONDAY, TUESDAY, FRIDAY];
    let copy: Copy = {};
    for (let tried = 0; tried < 3; tried += 1) copy = (await run(copy, all, { refused: '2026-11-10' })).copy;
    const sameDay = await run(copy, all);
    const nextDay = await run(sameDay.copy, all, { at: '2026-11-15T15:00:00Z' });

    expect(sameDay.run.notes.givenUp.map(({ path }) => path)).toEqual(['Budget review/2026-11-10']);
    expect(noteOf(sameDay.copy, '2026-11-10')).toBe('');
    expect(noteOf(nextDay.copy, '2026-11-10')).toContain('message tuesday');
  });

  it('is named with its day too when it waits for a picture for more than three runs', async () => {
    const all = [MONDAY, { ...TUESDAY, pictures: 1 }, FRIDAY];
    let copy: Copy = {};
    for (let tried = 0; tried < 3; tried += 1) copy = (await run(copy, all, { noPictureOf: 'tuesday' })).copy;
    const next = await run(copy, all, { noPictureOf: 'tuesday' });

    expect(next.run.notes.givenUp.map(({ path }) => path)).toEqual(['Budget review/2026-11-10: a picture of Jane Doe']);
  });

  it('is written after a prune that took an older day away', async () => {
    const first = await run({}, [MONDAY, TUESDAY, FRIDAY], { refused: '2026-11-10' });
    const files = createFilesFake({ texts: first.copy });
    const [prune] = await chatsPrunes({ files, logger: createLoggerFake(), kbRoot: 'kb', timezone: 'UTC' }, '2026-11-10');
    const old = (prune?.units ?? []).filter((unit) => unit.note.includes('2026-11-09'));
    await prune?.commit(old, []);

    const next = await run({ ...first.copy, ...Object.fromEntries(files.written) }, [MONDAY, TUESDAY, FRIDAY]);

    expect(old).toHaveLength(1);
    expect(noteOf(next.copy, '2026-11-10')).toContain('message tuesday');
  });

  it('is not written any more once a prune let its day go', async () => {
    const all = [MONDAY, TUESDAY, FRIDAY];
    const first = await run({}, all, { refused: '2026-11-10' });
    const state = parseChatsState(JSON.parse(first.copy[STATE] ?? '{}'));
    if (!state.ok) throw new Error(state.error.message);
    const marked = { ...first.copy, [STATE]: serializeChatsState({ ...state.value, prunedBefore: '2026-11-12' }) };

    const second = await run(marked, all);
    const third = await run(second.copy, all);

    expect(noteOf(second.copy, '2026-11-10')).toBe('');
    expect(second.run.summary.failed).toBe(0);
    expect(third.days).toStrictEqual([]);
  });
});
