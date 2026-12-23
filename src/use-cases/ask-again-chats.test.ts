import { describe, expect, it } from 'bun:test';
import type { ChatMessage } from '../domain/chat-message.ts';
import { err } from '../domain/result.ts';
import { ASKED_SOURCES, depsOf } from '../test-helpers/ask-again-sources.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { createLastTries } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import { createSyncChats } from './sync-chats.ts';
import { createSyncNotebook } from './sync-notebook.ts';

// What each last try says of Microsoft: busy or not.
const listening = (): { readonly said: ReadonlyArray<boolean | undefined>; readonly lastTries: LastTries } => {
  const said: (boolean | undefined)[] = [];
  const lastTries: LastTries = async (work, busy) => {
    const answer = await work();
    said.push(busy(answer));
    return answer;
  };
  return { said, lastTries };
};

describe('the last try of a page or a chat', () => {
  it('a page of a notebook that Microsoft is too busy to give tells so', async () => {
    const files = createFilesFake();
    const { said, lastTries } = listening();
    const page = { id: 'a', title: 'Kick-off', created: '', lastModified: '2026-09-08T09:00:00Z', webUrl: '' };
    const fake = createNotebookReaderFake({ sections: { nb: [{ id: 's', name: 'Meetings', group: '' }] }, pages: { s: [page] } });
    const reader: typeof fake = { ...fake, pageMarkdown: async () => err({ kind: 'throttled', message: 'too many requests' }) };
    for (const day of ['10', '11', '12', '13']) {
      const deps = depsOf({ files, now: `2026-09-${day}T10:00:00Z`, refused: true, first: false, lastTries });
      await createSyncNotebook({ ...deps, reader })({ notebook: { id: 'nb', name: 'Notes', webUrl: '', site: { id: 's1', name: 'Contoso' } }, dryRun: false, concurrency: 1 });
    }

    expect(said).toEqual([true]);
  });

  it('a chat whose messages Teams is too busy to give tells so', async () => {
    const [chat] = ASKED_SOURCES.filter((source) => source.name === 'a picture of a chat');
    const files = createFilesFake();
    for (const hour of ['10', '11', '12']) await chat?.run({ files, now: `2026-09-10T${hour}:00:00Z`, refused: true, first: hour === '10' });
    const { said, lastTries } = listening();
    const deps = depsOf({ files, now: '2026-09-11T10:00:00Z', refused: true, first: false, lastTries });
    const fake = createChatReaderFake({ chats: [{ id: 'chat', kind: 'group', topic: 'Budget', members: [], lastMessageAt: '2026-09-08T09:00:00Z' }] });
    const reader: typeof fake = { ...fake, messages: async () => err({ kind: 'throttled', message: 'too many requests' }) };
    const drive = createDriveReaderFake();
    await createSyncChats({ ...deps, reader, drive, convertFile: createConvertFile({ ...deps, reader: drive }) })({ maxBytes: 1, all: true, dryRun: false, concurrency: 1 });

    expect(said).toEqual([true]);
  });
});

describe('many chats out of tries for a picture, while Teams is busy', () => {
  it('are asked for three in a run, those that wait longest first, after the chats with a new message', async () => {
    const files = createFilesFake();
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const run = async (now: string, moved: ReadonlyArray<string> = []): Promise<ReadonlyArray<string>> => {
      const deps = depsOf({ files, now, refused: true, first: false, lastTries: createLastTries(async (work) => work()) });
      const at = (id: string): string => (moved.includes(id) ? '2026-09-09T09:00:00Z' : '2026-09-08T09:00:00Z');
      const message = (id: string): ChatMessage => ({ id: `m-${id}`, author: 'Jane Doe', sent: '2026-09-08T09:00:00Z', text: '', files: [], pictures: 1, webUrl: '' });
      const reader = createChatReaderFake({
        chats: ids.map((id) => ({ id, kind: 'group' as const, topic: `Chat ${id}`, members: [], lastMessageAt: at(id) })),
        messages: Object.fromEntries(ids.map((id) => [id, [message(id)]])),
        failPicturesOf: ids.map((id) => `m-${id}`),
      });
      const asked: string[] = [];
      const listened: typeof reader = {
        ...reader,
        pictures: async (chat, id) => {
          asked.push(chat);
          return reader.pictures(chat, id);
        },
      };
      const drive = createDriveReaderFake();
      await createSyncChats({ ...deps, reader: listened, drive, convertFile: createConvertFile({ ...deps, reader: drive }) })({
        maxBytes: 1,
        all: true,
        dryRun: false,
        concurrency: 1,
      });
      return asked;
    };
    for (const hour of ['10', '11', '12']) await run(`2026-09-10T${hour}:00:00Z`);

    expect(await run('2026-09-11T10:00:00Z')).toEqual(['a', 'b', 'c']);
    expect(await run('2026-09-12T10:00:00Z', ['b'])).toEqual(['b', 'd', 'e', 'a']);
  });
});

describe('a day of a chat with a picture that never comes', () => {
  it('is not counted as written when it is made again without a change', async () => {
    const [chat] = ASKED_SOURCES.filter((source) => source.name === 'a picture of a chat');
    const files = createFilesFake();

    const first = await chat?.run({ files, now: '2026-09-10T10:00:00Z', refused: true, first: true });
    const second = await chat?.run({ files, now: '2026-09-11T10:00:00Z', refused: true, first: false });

    expect(first?.ok && first.value.summary.converted).toBe(1);
    expect(second?.ok && second.value.summary.converted).toBe(0);
  });
});
