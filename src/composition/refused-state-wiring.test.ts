import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createListReaderFake } from '../test-helpers/list-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createPeopleReaderFake } from '../test-helpers/people-reader-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, exitCodeOf } from './exit-code.ts';

const CUT = '---\noriginal: ./Offsite.eml\n---\n\nYes.\n\n[Quoted reply chain removed — pass --keep-quoted true to include it]\n';

type Source = { readonly name: string; readonly folder: string; readonly folders: Readonly<Record<string, ReadonlyArray<string>>>; readonly state: unknown };

const filesOf = (folder: string): ReadonlyArray<string> => [`${folder}/files/Fwd/Offsite.eml`, `${folder}/files/Fwd/Offsite.eml.md`];

const threadOf = (folder: string): unknown => ({
  ...{ folder: 't', conversationIds: ['c1'], file: 'note.md', messageIds: ['m1'], lastMessage: '2026-05-12T09:31:00Z' },
  ...{ attachments: [], inlineImages: [], files: filesOf(folder) },
});

const LEADS = 'kb/Group inboxes/Leads';
const DAY = { file: 'kb/Chats/Offsite/2026-12-20.md', hash: 'h', messages: 1, held: filesOf('kb/Chats') };

// The sources that mend the files of version 0.3.0 before their sync, each with a state that names what it holds.
const SOURCES: ReadonlyArray<Source> = [
  {
    name: 'the mailbox',
    folder: 'kb/Mailbox',
    folders: { kb: ['Mailbox'] },
    state: { version: 2, source: { kind: 'mailbox', id: 'me', name: 'Mailbox' }, threads: { t1: threadOf('kb/Mailbox') } },
  },
  {
    name: 'a group inbox',
    folder: LEADS,
    folders: { kb: ['Group inboxes'], 'kb/Group inboxes': ['Leads'] },
    state: { version: 1, source: { kind: 'group', id: 'g1', name: 'Leads' }, threads: { t1: threadOf(LEADS) } },
  },
  {
    name: 'the chats',
    folder: 'kb/Chats',
    folders: { kb: ['Chats'] },
    state: {
      ...{ version: 1, source: { kind: 'chats', id: 'chats', name: 'Chats' }, follow: 'all', zone: 'UTC' },
      chats: { c1: { name: 'Offsite', folder: 'Offsite', kind: 'group', lastMessageAt: '', days: { '2026-12-20': DAY } } },
    },
  },
];

const holding = ({ folder, folders, state }: Source): FilesFake =>
  createFilesFake({
    directories: folders,
    texts: { [`${folder}/.sync-state.json`]: JSON.stringify(state), [`${folder}/files/Fwd/Offsite.eml`]: 'raw', [`${folder}/files/Fwd/Offsite.eml.md`]: CUT },
  });

// A disk that needs a moment for each state, so that the run holds the next one back, and that refuses the saves named.
const refusing = (disk: FilesFake, refused: (save: number) => boolean): FilesFake => {
  let saves = 0;
  const writeText: FilesFake['writeText'] = async (path, text) => {
    if (!path.endsWith('.sync-state.json')) return disk.writeText(path, text);
    saves += 1;
    const save = saves;
    await Bun.sleep(20);
    return refused(save) ? err({ kind: 'write-failed', path, message: 'EBUSY: locked' }) : disk.writeText(path, text);
  };
  return { ...disk, writeText };
};

const update = async (files: FilesFake): Promise<{ readonly exit: number; readonly shown: string }> => {
  const prompt = createPromptFake([]);
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files,
    prompt,
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake(),
    reader: createDriveReaderFake(),
    mail: createMailReaderFake(),
    group: createGroupReaderFake({ groups: [{ id: 'g1', name: 'Leads', mail: 'leads@example.com' }] }),
    todo: createTodoReaderFake(),
    team: createTeamReaderFake(),
    people: createPeopleReaderFake(),
    calendar: createCalendarReaderFake(),
    notebook: createNotebookReaderFake(),
    list: createListReaderFake(),
    plan: createPlanReaderFake(),
    chat: createChatReaderFake(),
    api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
  });
  const outcome = await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false });
  return { exit: exitCodeOf(outcome), shown: JSON.stringify(prompt) };
};

const stateOf = (disk: FilesFake, { folder }: Source): unknown => JSON.parse(disk.written.get(`${folder}/.sync-state.json`) ?? '');

const NAMED = 'EBUSY: locked';

describe('a disk that refuses the state of a copy from 0.3.0', () => {
  for (const source of SOURCES) {
    const undisturbed = async (): Promise<unknown> => {
      const disk = holding(source);
      await update(disk);
      return stateOf(disk, source);
    };

    // The first save is the one of the repair of older files. Refused, the next run does that repair again.
    it(`one time loses nothing of ${source.name}`, async () => {
      for (const refused of [1, 2]) {
        const disk = holding(source);
        const ran = await update(refusing(disk, (save) => save === refused));
        expect(JSON.stringify(stateOf(disk, source))).toContain('Offsite.eml');
        expect(ran.exit).toBe(EXIT_DONE);
        expect(ran.shown).not.toContain(NAMED);
        if (refused === 1) await update(disk);

        expect(stateOf(disk, source)).toEqual(await undisturbed());
      }
    });

    it(`to the end is told for ${source.name}, and the next run saves the same state`, async () => {
      for (const from of [1, 2, 3]) {
        const disk = holding(source);
        const ran = await update(refusing(disk, (save) => save >= from));
        expect(ran.exit).toBe(EXIT_DONE_WITH_FAILURES);
        expect(ran.shown).toContain(NAMED);

        const next = await update(disk);
        expect(stateOf(disk, source)).toEqual(await undisturbed());
        expect(next.exit).toBe(EXIT_DONE);
      }
    });
  }
});
