import { describe, expect, it } from 'bun:test';
import { compareText } from '../domain/utilities/compare-text.ts';
import type { Change } from '../domain/change-row.ts';
import type { Chat } from '../domain/chat.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { ok } from '../domain/result.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertAttachment } from './convert-attachment.ts';
import { createConvertFile } from './convert-file.ts';
import { withCursorFiles } from './cursor-files.ts';
import { createPacedStates } from './paced-states.ts';
import type { PacedStates } from './paced-states.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import { createRenderThread } from './render-thread.ts';
import { withKbRoot } from './rooted-files.ts';
import { withSteadyWrites } from './steady-files.ts';
import { createSyncChats } from './sync-chats.ts';
import { createSyncMailbox } from './sync-mailbox.ts';
import type { SyncMailboxDeps } from './sync-mailbox.ts';

// A source whose state takes long to save has several items done between two saves. A run that is killed
// there, at any step, may lose none of them.
const ITEMS = Array.from({ length: 12 }, (_, at) => `item${String(at).padStart(2, '0')}`);
const LIMITS = { maxBytes: 1024 * 1024, concurrency: 2, dryRun: false };

// Each save takes a second, and the reads of three items pass before the next one is due.
const SAVE_MS = 1_000;
const ITEM_MS = 3_000;

type Machine = {
  readonly states: PacedStates;
  readonly record: RecordChanges;
  readonly tick: () => void;
  readonly steps: () => number;
  readonly killed: Promise<'killed'>;
};

// The disk and the change file of one run, which is killed at its step `killAt`: from there on nothing
// it does comes back.
const machine = (disk: FilesFake, rows: Change[], killAt: number): Machine => {
  let time = 0;
  let steps = 0;
  let kill = (): void => {};
  const killed = new Promise<'killed'>((resolve) => (kill = () => resolve('killed')));
  const step = async <T>(work: () => Promise<T>): Promise<T> => {
    steps += 1;
    if (steps < killAt) return work();
    kill();
    return new Promise<never>(() => {});
  };
  const files = {
    ...disk,
    writeText: async (path: string, text: string) => {
      if (path.endsWith('.sync-state.json')) time += SAVE_MS;
      return step(async () => disk.writeText(path, text));
    },
    writeBytes: async (path: string, bytes: Uint8Array) => step(async () => disk.writeBytes(path, bytes)),
    move: async (from: string, to: string) => step(async () => disk.move(from, to)),
  };
  return {
    states: createPacedStates(withKbRoot(withCursorFiles(withSteadyWrites(files)), 'kb'), () => time),
    record: async (changes) =>
      step(async () => {
        rows.push(...changes);
        return ok(undefined);
      }),
    tick: () => {
      time += ITEM_MS;
    },
    steps: () => steps,
    killed,
  };
};

type Source = {
  readonly name: string;
  // One run on this disk, on the first day or after each item got one more message. Gives how many items it read.
  readonly run: (disk: FilesFake, on: Machine, second: boolean) => Promise<number>;
};

type Shared = Pick<SyncMailboxDeps, 'files' | 'clock' | 'logger' | 'progress' | 'kbRoot'> & { readonly timezone: string };

const sharedOn = (on: Machine, second: boolean): Shared => ({
  files: on.states.files,
  clock: createClockFake(second ? '2026-09-12T08:00:00Z' : '2026-09-11T08:00:00Z'),
  logger: createLoggerFake(),
  progress: createProgressFake(),
  kbRoot: 'kb',
  timezone: 'UTC',
});

const SOURCES: ReadonlyArray<Source> = [
  {
    name: 'the chats',
    run: async (disk, on, second) => {
      const shared = sharedOn(on, second);
      const last = second ? '2026-09-10T10:00:00Z' : '2026-09-10T09:00:00Z';
      const chats = ITEMS.map((id): Chat => ({ id, kind: 'group', topic: `About ${id}`, members: [], lastMessageAt: last }));
      const message = (id: string, sent: string): ChatMessage => ({ id: `${id}-${sent}`, author: 'Jane Doe', sent, text: `${id} at ${sent}`, files: [], pictures: 0, webUrl: '' });
      const reader = createChatReaderFake({
        chats,
        messages: Object.fromEntries(ITEMS.map((id) => [id, [message(id, '2026-09-10T09:00:00Z'), ...(second ? [message(id, last)] : [])]])),
      });
      const timed = {
        ...reader,
        messages: async (...asked: Parameters<typeof reader.messages>) => {
          on.tick();
          return reader.messages(...asked);
        },
      };
      const drive = createDriveReaderFake();
      const sync = createSyncChats({ ...shared, saveState: on.states.save, reader: timed, drive, convertFile: createConvertFile({ ...shared, reader: drive }) });
      const done = await on.states.during(async () => sync({ ...LIMITS, all: true, recordChanges: on.record }));
      if (!done.done.ok || !done.saved.ok) throw new Error('the run failed');
      return reader.calls.filter((call) => call.startsWith('messages:')).length;
    },
  },
  {
    name: 'the mailbox',
    run: async (disk, on, second) => {
      const shared = sharedOn(on, second);
      const mail = (id: string, more: boolean): MailMessage => ({
        ...{ id: `${id}-${more ? 'b' : 'a'}`, conversationId: id, subject: `About ${id}`, received: more ? '2026-09-10T10:00:00Z' : '2026-09-10T09:00:00Z' },
        ...{ hasAttachments: false, from: { name: 'Jane Doe', address: 'jane@example.com' }, to: [], isDeleted: false },
      });
      // The cursor of this day is on the disk: the source says that nothing is new.
      const swept = [...disk.written].some(([path, text]) => path.endsWith('.sync-cursor.json') && text.includes(`cursor-${second}`));
      const held = ITEMS.map((id) => mail(id, second));
      const reader = createMailReaderFake({
        folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }],
        pages: [{ messages: swept ? [] : held, skipped: 0, deltaLink: `cursor-${second}` }],
        conversations: Object.fromEntries(ITEMS.map((id) => [id, second ? [mail(id, false), mail(id, true)] : [mail(id, false)]])),
        bodies: Object.fromEntries(ITEMS.flatMap((id) => [mail(id, false), mail(id, true)].map((one) => [one.id, `body of ${one.id}`]))),
      });
      const drive = createDriveReaderFake();
      const render = createRenderThread({
        ...shared,
        reader,
        drive,
        convertFile: createConvertFile({ ...shared, reader: drive }),
        convertAttachment: createConvertAttachment({ ...shared, reader, unpackArchive: drive.localArchive, convertLocal: drive.localMarkdown }),
        mailboxRoot: 'kb/Mailbox',
        sourceName: 'Mailbox',
      });
      let read = 0;
      const sync = createSyncMailbox({
        ...shared,
        saveState: on.states.save,
        reader,
        renderThread: async (input) => {
          on.tick();
          read += 1;
          return render(input);
        },
      });
      const done = await on.states.during(async () => sync({ ...LIMITS, recordChanges: on.record }));
      if (!done.done.ok || !done.saved.ok) throw new Error('the run failed');
      return read;
    },
  },
];

const NEVER_KILLED = Number.POSITIVE_INFINITY;

// A run for each step takes many seconds on a busy computer.
const STEPS_MS = 120_000;

const copyOf = (disk: FilesFake): FilesFake => createFilesFake({ texts: Object.fromEntries(disk.written) });

// The fields of a state in one order: a run that is killed can set two marks in another order than a whole run.
const inOneOrder = (path: string, text: string): string =>
  path.endsWith('.sync-state.json')
    ? JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(text) as object).toSorted(([left], [right]) => compareText(left, right))), null, 2)
    : text;

// The notes and the states, without what says when a run was.
const contentOf = (disk: FilesFake): Readonly<Record<string, string>> =>
  Object.fromEntries(
    [...disk.written]
      .filter(([path]) => !path.includes('/_archive/') && !path.endsWith('.sync-cursor.json') && !path.endsWith('_sync-report.md'))
      .map(([path, text]) => [path, inOneOrder(path, text).replaceAll(/^synced_at: .*$/gm, '')])
  );

for (const source of SOURCES) {
  describe(`a run of ${source.name} that is killed`, () => {
    const firstDay = async (): Promise<FilesFake> => {
      const disk = createFilesFake();
      await source.run(disk, machine(disk, [], NEVER_KILLED), false);
      return disk;
    };

    it('saves its state a few times only', async () => {
      const disk = await firstDay();
      const before = disk.writeLog.length;
      expect(await source.run(disk, machine(disk, [], NEVER_KILLED), true)).toBe(ITEMS.length);

      const saves = disk.writeLog.slice(before).filter((path) => path.endsWith('.sync-state.json')).length;
      expect(saves).toBeGreaterThan(1);
      expect(saves).toBeLessThan(ITEMS.length / 2 + 2);
    });

    it(
      'at any step loses nothing and gives each row, when the next run ends',
      async () => {
        for (const second of [false, true]) {
          const start = second ? await firstDay() : createFilesFake();
          const whole = copyOf(start);
          const undisturbed = machine(whole, [], NEVER_KILLED);
          await source.run(whole, undisturbed, second);

          for (let killAt = 1; killAt <= undisturbed.steps(); killAt += 1) {
            const disk = copyOf(start);
            const rows: Change[] = [];
            const dying = machine(disk, rows, killAt);
            expect(await Promise.race([source.run(disk, dying, second), dying.killed])).toBe('killed');

            await source.run(disk, machine(disk, rows, NEVER_KILLED), second);

            expect(contentOf(disk)).toEqual(contentOf(whole));
            expect(new Set(rows.map(({ key }) => key)).size).toBe(ITEMS.length);
            expect(rows.length).toBeLessThanOrEqual(ITEMS.length + 6);
          }
        }
      },
      STEPS_MS
    );
  });
}
