import { describe, expect, it } from 'bun:test';
import type { MailMessage } from '../domain/mail-message.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { changeState } from '../test-helpers/change-state.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { FOLDERS, WHOLE, copiesOf, message, run, withoutMarks, worldOf } from '../test-helpers/repair-world.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';

const ASKS: ReadonlyArray<{ readonly name: string; readonly ask: Partial<RunSyncInput>; readonly state: string }> = [
  { name: 'a mailbox', ask: { mailbox: true }, state: 'kb/Mailbox/.sync-state.json' },
  { name: 'a group inbox', ask: { groupId: 'g1' }, state: 'kb/Group inboxes/Leads/.sync-state.json' },
];
const BUSY = { kind: 'throttled', message: 'busy' } as const;
const CARD = '/_attachments/Saved.eml.md';

const reply = (id: string, received: string): MailMessage => ({ ...message, id, received, hasAttachments: false });
const REPLIES = [message, reply('m2', '2026-09-11T09:00:00Z'), reply('m3', '2026-09-12T09:00:00Z')];

// The mail with its replies up to this day.
const mailOn = (count: number, over: MailReaderSeed = {}): MailReaderSeed => {
  const messages = REPLIES.slice(0, count);
  const bodies = Object.fromEntries(messages.map(({ id }) => [id, `See https://contoso.sharepoint.com/sites/papers/Notes.msg ${id}`]));
  return { conversations: { c1: messages, 'g1|c1': messages }, bodies, pages: [{ messages, skipped: 0, deltaLink: `cursor${count}` }], ...over };
};

describe('a mail with a saved mail in it, in a copy of version 0.3.0', () => {
  for (const { name, ask, state } of ASKS) {
    const old = async (written: string): Promise<{ readonly files: FilesFake; readonly shown: string; readonly note: string }> => {
      const files = createFilesFake(FOLDERS);
      await run(files, { ...ask, command: 'sync' }, { ...worldOf(WHOLE), mail: mailOn(1) });
      await changeState(files, state, withoutMarks);
      const path = [...files.written.keys()].find((one) => one.endsWith('/offsite.md')) ?? '';
      files.written.set(path, `${files.written.get(path) ?? ''}${written}`);
      const shown = await run(files, {}, { ...worldOf(WHOLE), mail: mailOn(2), delivered: REPLIES[1]?.received, now: '2026-09-11T10:00:00Z' });
      return { files, shown, note: files.written.get(path) ?? '' };
    };

    it(`is not taken for one in which somebody wrote, when a reply came before the first update: ${name}`, async () => {
      const { files, shown, note } = await old('');
      expect(note).toContain('Notes.msg m2');
      expect(copiesOf(files)).toStrictEqual([]);
      expect(shown).not.toContain('somebody had written');
    });

    it(`is copied when a reply came and somebody wrote in it: ${name}`, async () => {
      const { files, shown, note } = await old('\nAsk Ben\n');
      expect(note).toContain('Notes.msg m2');
      expect(copiesOf(files).filter((copy) => copy.endsWith('\nAsk Ben\n'))).toHaveLength(1);
      expect(shown).toContain('1 note in which somebody had written was written again.');
    });
  }
});

describe('a card of a saved mail in which somebody wrote, while a list of its mail is refused on each day', () => {
  for (const { name, ask } of ASKS) {
    it(`is copied and told one time: ${name}`, async () => {
      const files = createFilesFake(FOLDERS);
      await run(files, { ...ask, command: 'sync' }, { ...worldOf(WHOLE), mail: mailOn(1) });
      const told: string[] = [];
      for (const day of ['11', '12', '13', '14', '15']) {
        const card = [...files.written.keys()].find((path) => path.endsWith(CARD) && !path.includes('/_archive/')) ?? '';
        if (day === '12') files.written.set(card, `${files.written.get(card) ?? ''}\nAsk Zoe\n`);
        const mail = mailOn(2, day === '15' ? {} : { failCalls: { sharepointLinks: BUSY } });
        const shown = await run(files, {}, { ...worldOf(WHOLE), mail, delivered: REPLIES[1]?.received, now: `2026-09-${day}T10:00:00Z` });
        if (shown.includes('somebody had written')) told.push(day);
      }
      expect(told).toEqual(['12']);
      expect(copiesOf(files)).toHaveLength(1);
    });
  }
});

describe('the chats, in the copy of this version', () => {
  it('are not looked through for what an older version left', async () => {
    const files = createFilesFake(FOLDERS);
    await run(files, { chats: true, command: 'sync' }, worldOf(WHOLE));

    expect(JSON.parse(files.written.get('kb/Chats/.sync-state.json') ?? '')).toMatchObject({ carriedMended: true, cutAsked: true });
  });
});

describe('a mail with a saved mail in it, in the copy of this version', () => {
  for (const { name, ask } of ASKS) {
    it(`is not taken for one in which somebody wrote, when a list was refused and a reply came: ${name}`, async () => {
      const files = createFilesFake(FOLDERS);
      await run(files, { ...ask, command: 'sync' }, { ...worldOf(WHOLE), mail: mailOn(1) });
      await run(files, {}, { ...worldOf(WHOLE), mail: mailOn(2, { failCalls: { sharepointLinks: BUSY } }), delivered: REPLIES[1]?.received, now: '2026-09-11T10:00:00Z' });
      await run(files, {}, { ...worldOf(WHOLE), mail: mailOn(3), delivered: REPLIES[2]?.received, now: '2026-09-12T10:00:00Z' });

      expect([...files.written].find(([path]) => path.endsWith('/offsite.md'))?.[1]).toContain('Notes.msg m3');
      expect(copiesOf(files)).toStrictEqual([]);
      expect(files.written.get('kb/_sync-report.md')).not.toContain('somebody had written');
    });

    it(`has a card that the disk refused in the first run by the next one, and the report names it: ${name}`, async () => {
      const files = createFilesFake(FOLDERS);
      const writeText: typeof files.writeText = async (path, text) =>
        path.endsWith(CARD) ? { ok: false, error: { kind: 'write-failed', path, message: 'the disk is full' } } : files.writeText(path, text);
      await run({ ...files, writeText }, { ...ask, command: 'sync' }, worldOf(WHOLE));

      expect([...files.written.keys()].some((path) => path.endsWith(CARD))).toBe(false);
      expect(files.written.get('kb/_sync-report.md')).toContain('Saved.eml: write-failed: the disk is full');

      await run(files, {}, { ...worldOf(WHOLE), now: '2026-09-11T10:00:00Z' });
      expect([...files.written].find(([path]) => path.endsWith(CARD))?.[1]).toContain('> Shall we meet?');
      expect(files.written.get('kb/_sync-report.md')).not.toContain('the disk is full');
    });
  }
});
