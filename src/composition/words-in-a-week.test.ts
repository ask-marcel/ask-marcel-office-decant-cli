import { describe, expect, it } from 'bun:test';
import type { MailMessage } from '../domain/mail-message.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { FOLDERS, MEETING, WHOLE, message, run, worldOf } from '../test-helpers/repair-world.ts';
import type { World } from '../test-helpers/repair-world.ts';

const DAYS = ['11', '12', '13', '14', '15', '16'] as const;
const CARRIED = ['Seats.csv', 'Talk.msg', 'Report.docx', 'Letter.pdf'].map((name, at) => ({ id: `a${at + 1}`, name, contentType: '', size: 10 }));

// On each day the thread has one more message, and the meeting is in another room.
const worldOn = (day: string): World => {
  const later = DAYS.filter((one) => one <= day).map((one): MailMessage => ({ ...message, id: `m${one}`, received: `2026-09-${one}T08:00:00Z`, hasAttachments: false }));
  const messages = [message, ...later];
  return {
    ...worldOf(WHOLE),
    now: `2026-09-${day}T10:00:00Z`,
    delivered: messages.at(-1)?.received ?? '',
    mail: {
      pages: [{ messages: messages.slice(-1), skipped: 0, deltaLink: `cursor ${day}` }],
      conversations: { c1: messages, 'g1|c1': messages },
      bodies: Object.fromEntries(messages.map(({ id }) => [id, `Word ${id}.`])),
    },
    calendar: {
      changes: [{ id: 'e1', removed: false }],
      events: { e1: { ...MEETING, location: `Room ${day}`, lastModified: `2026-09-${day}T07:00:00Z` } },
      attachments: { e1: CARRIED },
      markdown: Object.fromEntries(CARRIED.map(({ id }) => [id, WHOLE])),
    },
  };
};

const PARTED = [
  { name: 'a group inbox', ask: { groupId: 'g1' } },
  { name: 'the mailbox', ask: { mailbox: true } },
  { name: 'the calendar', ask: { calendar: true } },
];

const notesOf = (files: FilesFake): ReadonlyArray<string> =>
  [...files.written.keys()].filter((path) => path.endsWith('.md') && !path.startsWith('kb/_archive/') && !path.endsWith('/_sync-report.md'));

// How often each note was copied.
const copiesOfEach = (files: FilesFake): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>();
  for (const path of [...files.written.keys()].filter((one) => one.startsWith('kb/_archive/'))) {
    const note = path.split('/').slice(3).join('/');
    counts.set(note, (counts.get(note) ?? 0) + 1);
  }
  return counts;
};

const forget = (files: FilesFake): void => {
  for (const path of [...files.written.keys()].filter((one) => one.endsWith('/.note-texts.json'))) files.written.delete(path);
};

describe('a week in which the notes of each source change on each day', () => {
  for (const { name, ask } of PARTED) {
    it(`makes one copy of each note of ${name} at most when no text was known and nobody wrote`, async () => {
      const files = createFilesFake(FOLDERS);
      await run(files, { command: 'sync', ...ask }, worldOn('10'));
      forget(files);
      for (const day of DAYS) await run(files, { command: 'sync', ...ask }, worldOn(day));

      expect(copiesOfEach(files).size).toBeGreaterThan(1);
      expect([...copiesOfEach(files)].filter(([, count]) => count > 1)).toStrictEqual([]);
    });

    it(`keeps the words of a person in a copy of each note of ${name}, and each text that held them`, async () => {
      const files = createFilesFake(FOLDERS);
      await run(files, { command: 'sync', ...ask }, worldOn('10'));
      const paths = notesOf(files);
      for (const [at, path] of paths.entries()) files.written.set(path, `${files.written.get(path) ?? ''}\nAsk Ben ${at}.\n`);
      const texts = new Set(paths.map((path) => files.written.get(path) ?? ''));
      for (const day of DAYS) {
        await run(files, { command: 'sync', ...ask }, worldOn(day));
        for (const path of paths) if ((files.written.get(path) ?? '').includes('Ask Ben')) texts.add(files.written.get(path) ?? '');
      }

      const all = new Set(files.written.values());
      expect(paths.length).toBeGreaterThan(1);
      expect([...texts].filter((text) => !all.has(text))).toStrictEqual([]);
      expect([...copiesOfEach(files)].filter(([, count]) => count > 1)).toStrictEqual([]);
    });
  }
});
