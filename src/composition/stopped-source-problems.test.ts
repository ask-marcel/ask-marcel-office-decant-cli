import { describe, expect, it } from 'bun:test';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import { err, ok } from '../domain/result.ts';
import type { ConvertBytes, MarcelCommand } from '../infra/drive-reader-marcel.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { AppendText } from '../use-cases/ports/files.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

// Work that begins before Microsoft refuses anything, and ends when the test says so.
type Late = { readonly begin: () => Promise<void>; readonly begun: Promise<void>; readonly end: () => void };

const lateWork = (): Late => {
  let [started, end] = [(): void => {}, (): void => {}];
  const begun = new Promise<void>((resolve) => (started = resolve));
  const ended = new Promise<void>((resolve) => (end = resolve));
  return {
    begun,
    begin: async () => {
      started();
      await ended;
    },
    end: () => end(),
  };
};

const LAST = '2026-09-08T09:00:00Z';
const HOUR = err({ type: 'api_error' as const, status: 429, message: 'TooManyRequests', retryAfterSeconds: 3600 });
const PICTURE = '<p>Hello<img itemtype="http://schema.skype.com/AMSImage" src="https://example.com/1"></p>';
const TITLES = ['Chat 0', 'Chat 1', 'Chat 2', 'Chat 3', 'Chat 4'];

const itemsOf = (files: FilesFake): ReadonlyArray<string> => {
  const [text = ''] = [...files.written].filter(([path]) => path.endsWith('/problems.jsonl')).map(([, held]) => held);
  return text
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => (JSON.parse(line) as { readonly item: string }).item);
};

// `rows` waits until the problem file holds so many rows.
type Disk = { readonly files: FilesFake; readonly append: AppendText; readonly rows: (count: number) => Promise<void> };

const diskOf = (): Disk => {
  const files = createFilesFake({ directories: { kb: ['Chats'] }, texts: { 'kb/Chats/.sync-state.json': serializeChatsState({ ...emptyChatsState(), follow: 'all' }) } });
  const looks: Array<() => void> = [];
  const append: AppendText = async (path, text) => {
    const written = await files.writeText(path, `${files.written.get(path) ?? ''}${text}`);
    for (const look of looks) look();
    return written;
  };
  const rows = async (count: number): Promise<void> =>
    new Promise((resolve) => {
      const look = (): void => {
        if (itemsOf(files).length >= count) resolve();
      };
      looks.push(look);
      look();
    });
  return { files, append, rows };
};

// Microsoft gives the messages of the first `gives` chats, and asks the others for a wait of an hour once `refuses` lets
// it: the third such wait stops the source. `stopped` is called at that moment.
type Busy = { readonly gives: number; readonly refuses: (read: number) => Promise<void>; readonly convert?: ConvertBytes; readonly stopped?: () => void };

// The wired program over chats of one message with a picture that nobody can get.
const update = async (
  { files, append }: Pick<Disk, 'files' | 'append'>,
  { gives, refuses, convert = async () => ok({ text: 'Hello' }), stopped = () => {} }: Busy
): Promise<string> => {
  let reads = 0;
  const prompt = createPromptFake();
  const show = (text: string): void => {
    prompt.show(text);
    if (text.startsWith('stop: ')) stopped();
  };
  const list: MarcelCommand = {
    execute: async () =>
      ok({ chats: TITLES.map((title) => ({ id: `19:${title}@thread.v2`, title, chatType: 'chat', members: [], lastMessage: { composeTime: LAST } })), hasMoreData: false }),
  };
  const history: MarcelCommand = {
    execute: async () => {
      reads += 1;
      if (reads <= gives) return ok({ messages: [{ id: 'm1', composetime: LAST, messagetype: 'RichText/Html', imdisplayname: 'Jane Doe', content: PICTURE }], hasMore: false });
      await refuses(reads);
      return HOUR;
    },
  };
  const noPicture: MarcelCommand = { execute: async () => err({ type: 'api_error' as const, status: 404, message: 'itemNotFound' }) };
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: '', machineTimezone: 'UTC' }), {
    files,
    prompt: { ...prompt, show },
    logger: createLoggerFake(),
    mail: createMailReaderFake(),
    group: createGroupReaderFake(),
    calendar: createCalendarReaderFake(),
    clock: createClockFake('2026-09-09T08:00:00Z'),
    child: { bytes: convert, path: async () => ok({ text: '' }) },
    runFolders: { appendText: append, removeFolder: async () => ok(undefined) },
    api: {
      graph: {},
      fs: {},
      sleep: async () => {},
      commands: {
        'get-current-user': { execute: async () => ok({ id: 'me' }) },
        'list-teams-chats-with-messages': list,
        'list-teams-chat-history': history,
        'extract-teams-chat-message-images': noPicture,
        'convert-local-file-to-markdown': { execute: async () => ok({}), executeLocal: async () => ok({ text: 'Yes. Shall we meet?' }) },
      },
    },
  });
  await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, dryRun: false, concurrency: 4 });
  return prompt.shown.join('\n');
};

const reportOf = (files: FilesFake): string => files.written.get('kb/_sync-report.md') ?? '';

describe('the problems of a source that had to stop', () => {
  it('keeps the row that was on its way to the disk at the stop, one time, in the file and in the report', async () => {
    const disk = diskOf();
    const late = lateWork();
    let begun = 0;
    const append: AppendText = async (path, text) => {
      if (path.endsWith('/problems.jsonl') && (begun += 1) === 1) await late.begin();
      return disk.append(path, text);
    };
    // The write ends some time after the stop, so a program that does not wait for it is seen. One that waits is right at any speed.
    const stopped = (): void => void Bun.sleep(20).then(late.end);

    await update({ files: disk.files, append }, { gives: 1, refuses: async () => late.begun, stopped });

    expect(itemsOf(disk.files)).toEqual(['a picture of Jane Doe', 'Chats']);
    expect(reportOf(disk.files)).toContain('Chat 0/2026-09-08: a picture of Jane Doe');
  });

  it('writes no row of a conversion that ends after the stop, and still names what came before it', async () => {
    const disk = diskOf();
    const late = lateWork();
    let conversions = 0;
    const convert: ConvertBytes = async () => {
      conversions += 1;
      if (conversions === 2) await late.begin();
      return ok({ text: 'Hello' });
    };

    // The fifth chat is the third one that is refused, so it waits for the rows of the two before it.
    const refuses = async (read: number): Promise<void> => {
      await late.begun;
      await disk.rows(read < 5 ? 1 : 3);
    };

    await update(disk, { gives: 2, refuses, convert });
    const before = new Map(disk.files.written);
    late.end();
    // Time for a wrong write to show: nothing right happens here, so no speed makes this fail.
    await Bun.sleep(20);

    expect(conversions).toBe(2);
    expect(new Map(disk.files.written)).toEqual(before);
    expect(itemsOf(disk.files)).toEqual(['a picture of Jane Doe', 'Chat 2', 'Chat 3', 'Chats']);
    expect(reportOf(disk.files).match(/a picture of Jane Doe/g)).toHaveLength(1);
  });

  it('says how many older files it made whole when it is stopped in the middle of its work', async () => {
    const disk = diskOf();
    const late = lateWork();
    const mail = 'kb/Chats/Old/2026-09-07/Offsite.eml';
    const day = { file: 'kb/Chats/Old/2026-09-07.md', hash: 'h', messages: 1, held: [mail, `${mail}.md`] };
    const old = { name: 'Old', folder: 'Old', kind: 'group', lastMessageAt: '', days: { '2026-09-07': day } };
    disk.files.written.set('kb/Chats/.sync-state.json', JSON.stringify({ ...JSON.parse(serializeChatsState(emptyChatsState())), follow: 'all', zone: 'UTC', chats: { old } }));
    disk.files.written.set(mail, 'raw');
    disk.files.written.set(`${mail}.md`, '---\noriginal: ./Offsite.eml\n---\n\nYes.\n\n[Quoted reply chain removed — pass --keep-quoted true to include it]\n');
    let conversions = 0;
    const convert: ConvertBytes = async () => {
      conversions += 1;
      if (conversions === 1) await late.begin();
      return ok({ text: 'Hello' });
    };

    const shown = await update(disk, { gives: 1, refuses: async () => late.begun, convert });
    late.end();

    expect(shown).toContain('1 file of Chats, copied before');
  });
});
