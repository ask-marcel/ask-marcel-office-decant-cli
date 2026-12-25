import { describe, expect, it } from 'bun:test';
import { emptyMailboxState, serializeMailboxState, withFolderCursor } from '../domain/mail-state.ts';
import type { MailMessage } from '../domain/mail-message.ts';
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
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const STATE = 'kb/Mailbox/.sync-state.json';
const INBOX = { id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 };
const LOST: MailMessage = {
  id: 'm1',
  conversationId: 'conv-1',
  subject: 'Budget',
  received: '2026-01-05T09:00:00Z',
  hasAttachments: false,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [],
  isDeleted: false,
};

type Ran = { readonly shown: ReadonlyArray<string>; readonly calls: ReadonlyArray<string> };

// One update through the wired program, on the disk the run before left. The first page a run asks for
// holds the lost mail, and every later one is empty.
const update = async (files: FilesFake): Promise<Ran> => {
  const prompt = createPromptFake();
  const mail = createMailReaderFake({
    folders: [INBOX],
    pages: [
      { messages: [LOST], skipped: 0, deltaLink: 'cursor' },
      { messages: [], skipped: 0, deltaLink: 'cursor' },
    ],
    conversations: { 'conv-1': [LOST] },
  });
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: '', machineTimezone: 'UTC' }), {
    files,
    prompt,
    mail,
    logger: createLoggerFake(),
    reader: createDriveReaderFake(),
    group: createGroupReaderFake(),
    team: createTeamReaderFake(),
    todo: createTodoReaderFake(),
    calendar: createCalendarReaderFake(),
    people: createPeopleReaderFake(),
    chat: createChatReaderFake(),
    notebook: createNotebookReaderFake(),
    list: createListReaderFake(),
    plan: createPlanReaderFake(),
    clock: createClockFake(),
  });
  await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false });
  return { shown: prompt.shown, calls: mail.calls };
};

const oldCopy = (state: string): FilesFake => createFilesFake({ directories: { kb: ['Mailbox'] }, texts: { [STATE]: state } });
const looked = (ran: Ran): ReadonlyArray<string> => ran.shown.filter((line) => line.startsWith('Mailbox: looked one time'));

describe('the wired update of a copy that version 0.3.0 kept', () => {
  it('looks for lost mail in the first run only, and says on the screen what came back', async () => {
    const files = oldCopy(serializeMailboxState(withFolderCursor(emptyMailboxState(), INBOX.id, INBOX.name, 'cursor')));

    const first = await update(files);
    const second = await update(files);

    expect(looked(first)).toEqual(['Mailbox: looked one time for mail that version 0.3.0 did not copy. 1 conversation was missing, and the copy has it now.']);
    expect(first.calls).toContain('conversation:conv-1');
    expect(looked(second)).toStrictEqual([]);
  });

  it('is left as it is when its state cannot be read as one', async () => {
    const files = oldCopy('[1]');

    await update(files);

    expect(files.written.get(STATE) ?? '').not.toContain('"lostMail":');
  });

  // The save of what the look for pictures found is tried two times.
  it('says what came back also when the disk refuses the record of the pictures, and names that as failed', async () => {
    const files = oldCopy(serializeMailboxState(withFolderCursor(emptyMailboxState(), INBOX.id, INBOX.name, 'cursor')));
    let saves = 0;
    const writeText: FilesFake['writeText'] = async (path, text) => {
      if (path === STATE) saves += 1;
      const isRefused = path === STATE && (saves === 2 || saves === 3);
      return isRefused ? err({ kind: 'write-failed', path, message: 'EBUSY: locked' }) : files.writeText(path, text);
    };
    const first = await update({ ...files, writeText });

    expect(saves).toBeGreaterThan(3);
    expect(first.shown.join('\n')).toContain('Mailbox: looked one time for mail that version 0.3.0 did not copy. 1 conversation was missing, and the copy has it now.');
    expect(first.shown).toContain('Mailbox: 1 converted, 0 moved, 0 archived, 0 skipped, 1 failed.');
    expect(first.shown.join('\n')).toContain('EBUSY: locked');
    expect(files.written.get('kb/_sync-report.md')).toContain('Mailbox/.sync-state.json: what the look for its missing pictures found could not be saved');
    expect((await update(files)).shown.join('\n')).not.toContain('EBUSY');
    expect(files.written.get(STATE)).toContain('"picturesBrought": true');
  });
});
