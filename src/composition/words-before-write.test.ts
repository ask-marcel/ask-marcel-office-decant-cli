import { describe, expect, it } from 'bun:test';
import type { MailMessage } from '../domain/mail-message.ts';
import type { Files } from '../use-cases/ports/files.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { FOLDERS, MEETING, WHOLE, message, run, worldOf } from '../test-helpers/repair-world.ts';
import type { World } from '../test-helpers/repair-world.ts';
import { TWINS, choose, updateSaying, wholeCopy } from '../test-helpers/whole-copy-world.ts';
import type { Ran } from '../test-helpers/whole-copy-world.ts';
import { EXIT_DONE_WITH_FAILURES, exitCodeOf } from './exit-code.ts';

const RECORD = '/.note-texts.json';
const MAY_HAVE = 'somebody may have written in';

// Each note, also a page that the tool draws. A run only adds to the report of a source, so no line of it is lost.
const isNote = (path: string): boolean => path.endsWith('.md') && !path.includes('/_archive/') && (path === 'kb/_sync-report.md' || !path.endsWith('/_sync-report.md'));

const archived = (files: FilesFake): ReadonlyArray<string> => [...files.written.keys()].filter((path) => path.startsWith('kb/_archive/') && path.endsWith('.md'));

// Another word in each note, so that the loss of one shows.
const writeInEach = (files: FilesFake): ReadonlyMap<string, string> => {
  const words = [...files.written.keys()].filter(isNote).map((path, at) => [`Ask Ben ${at}.`, path] as const);
  for (const [word, path] of words) files.written.set(path, `${files.written.get(path) ?? ''}\n${word}\n`);
  return new Map(words);
};

// The notes whose words stand nowhere any more.
const lostIn = (files: FilesFake, words: ReadonlyMap<string, string>): ReadonlyArray<string> => {
  const all = [...files.written.values()].join('\n');
  return [...words].filter(([word]) => !all.includes(word)).map(([, path]) => path);
};

// A copy as version 0.3.0 leaves it, or one whose records of the texts are lost.
const forget = (files: FilesFake): void => {
  for (const path of [...files.written.keys()].filter((one) => one.endsWith(RECORD))) files.written.delete(path);
};

const everyKind = async (): Promise<FilesFake> => {
  const files = await wholeCopy();
  for (const { second } of TWINS) await choose(files, second, '2026-09-10T11:00:00Z');
  return files;
};

const daysOfChange = async (files: FilesFake): Promise<string> => {
  const shown: string[] = [];
  for (const day of ['11', '12', '13']) shown.push((await updateSaying(files, { edited: `2026-09-${day}T08:00:00Z` }, `2026-09-${day}T10:00:00Z`)).shown);
  return shown.join('\n');
};

describe('a copy of every kind of source, on three days with changes', () => {
  for (const isOld of [false, true]) {
    it(`has each word that a person wrote, also in a page that the tool draws, ${isOld ? 'when no text is known' : 'after the first copy'}`, async () => {
      const files = await everyKind();
      if (isOld) forget(files);
      const words = writeInEach(files);
      await daysOfChange(files);

      expect(lostIn(files, words)).toStrictEqual([]);
    });
  }

  it('has no copy of a page that the tool draws when nobody wrote in it, and says nothing of one', async () => {
    const files = await everyKind();
    const shown = await daysOfChange(files);

    expect(archived(files).filter((path) => (path.split('/').at(-1) ?? '').startsWith('_'))).toStrictEqual([]);
    expect(shown).not.toContain(MAY_HAVE);
  });
});

describe('six runs with other numbers each day', () => {
  const sixRuns = async (files: FilesFake): Promise<void> => {
    for (let day = 11; day < 17; day += 1) await updateSaying(files, { edited: `2026-09-${day}T08:00:00Z` }, `2026-09-${day}T10:00:00Z`);
  };
  const ofReport = (files: FilesFake): ReadonlyArray<string> => archived(files).filter((path) => path.endsWith('/_sync-report.md'));

  it('copy no overall report in which nobody wrote, and an old one of which no record tells one time', async () => {
    const files = await everyKind();
    const before = files.written.get('kb/_sync-report.md');
    await sixRuns(files);
    expect(ofReport(files)).toStrictEqual([]);
    expect(files.written.get('kb/_sync-report.md')).not.toBe(before);

    const old = await everyKind();
    forget(old);
    await sixRuns(old);
    expect(ofReport(old)).toHaveLength(1);
  });

  it('copy each note of which no record tells one time at most, and say that this is normal', async () => {
    const files = await everyKind();
    forget(files);
    const { shown } = await updateSaying(files, { edited: '2026-09-11T08:00:00Z' }, '2026-09-11T10:00:00Z');
    await sixRuns(files);
    const isMovedBySource = (path: string): boolean => /\/(?:SharePoint sites|To Do|Teams)\//.test(path) && !path.endsWith('/_index.md');
    const notes = archived(files)
      .filter((path) => !isMovedBySource(path))
      .map((path) => path.split('/').slice(3).join('/'));

    expect(notes.length).toBeGreaterThan(0);
    expect(notes).toHaveLength(new Set(notes).size);
    expect(shown).toContain('This is normal after the update from an older version.');
    expect(shown).not.toContain(MAY_HAVE);
  });
});

const LATER: MailMessage = { ...message, id: 'm9', received: '2026-09-11T08:00:00Z', hasAttachments: false };
const CARRIED = ['Seats.csv', 'Talk.msg', 'Report.docx', 'Letter.pdf'].map((name, at) => ({ id: `a${at + 1}`, name, contentType: '', size: 10 }));

// `isMore`: the thread got one more message, and the meeting another room.
const worldAt = (day: string, isMore: boolean): World => {
  const messages = isMore ? [message, LATER] : [message];
  const event = isMore ? { ...MEETING, location: 'Room 2', lastModified: '2026-09-09T07:00:00Z' } : MEETING;
  return {
    ...worldOf(WHOLE),
    now: `2026-09-${day}T10:00:00Z`,
    delivered: messages.at(-1)?.received ?? '',
    mail: {
      pages: [{ messages: isMore ? [LATER] : [message], skipped: 0, deltaLink: `cursor ${day}` }],
      conversations: { c1: messages, 'g1|c1': messages },
      bodies: { m1: 'See the files.', m9: 'One more word.' },
    },
    calendar: {
      changes: [{ id: 'e1', removed: false }],
      events: { e1: event },
      attachments: { e1: CARRIED },
      markdown: Object.fromEntries(CARRIED.map(({ id }) => [id, WHOLE])),
    },
  };
};

const PARTED = [
  { name: 'a thread of a group inbox', ask: { groupId: 'g1' } },
  { name: 'a thread of the mailbox', ask: { mailbox: true } },
  { name: 'a meeting', ask: { calendar: true } },
];

describe('the notes of the files', () => {
  for (const { name, ask } of PARTED) {
    for (const isOld of [false, true]) {
      it(`of ${name} that changed have each word that a person wrote, ${isOld ? 'when no text is known' : 'after the first copy'}`, async () => {
        const files = createFilesFake(FOLDERS);
        await run(files, { command: 'sync', ...ask }, worldAt('10', false));
        if (isOld) forget(files);
        const words = writeInEach(files);
        for (const day of ['11', '12']) await run(files, { command: 'sync', ...ask }, worldAt(day, true));

        expect(words.size).toBeGreaterThan(1);
        expect(lostIn(files, words)).toStrictEqual([]);
      });
    }

    it(`of ${name} in which nobody wrote get no copy`, async () => {
      const files = createFilesFake(FOLDERS);
      await run(files, { command: 'sync', ...ask }, worldAt('10', false));
      const shown = [];
      for (const day of ['11', '12']) shown.push(await run(files, { command: 'sync', ...ask }, worldAt(day, true)));

      expect(archived(files)).toStrictEqual([]);
      expect(shown.join('\n')).not.toContain(MAY_HAVE);
    });
  }
});

// A disk that takes no copy of a note.
const withoutCopies = (files: FilesFake): Files => ({
  ...files,
  writeText: async (path, text) =>
    path.startsWith('kb/_archive/') ? { ok: false, error: { kind: 'write-failed', path, message: 'the disk is full' } } : files.writeText(path, text),
});

describe('a note in which somebody wrote, on a disk that takes no copy', () => {
  it('stays as it is, and is copied and written by the next good run', async () => {
    const files = await everyKind();
    const words = writeInEach(files);
    const written = new Map(files.written);
    const edited = '2026-09-11T08:00:00Z';
    await updateSaying(withoutCopies(files), { edited }, '2026-09-11T10:00:00Z');

    expect(lostIn(files, words)).toStrictEqual([]);
    // What a source moves to the archive by itself needs no copy.
    const isMoved = (path: string): boolean => archived(files).some((copy) => copy.endsWith(path.slice('kb'.length)));
    expect([...words.values()].filter((path) => !isMoved(path) && files.written.get(path) !== written.get(path))).toStrictEqual([]);
    await updateSaying(files, { edited }, '2026-09-12T10:00:00Z');
    expect(lostIn(files, words)).toStrictEqual([]);
    expect(archived(files).filter((path) => path.endsWith('/Meetings/Other.md'))).toHaveLength(1);
  });
});

const PAGE = /\/_(?:index|board|members|org-chart)\.md$/;

describe('a page that the tool draws and that could not be written', () => {
  const edited = '2026-09-11T08:00:00Z';
  const failedIn = ({ outcome }: Ran): ReadonlyArray<string> => (outcome.ok ? outcome.value.flatMap(({ notes }) => notes.failed.map(({ path }) => path)) : []);
  const exitOf = ({ outcome }: Ran): number => exitCodeOf(outcome);

  it('is named as a failure of its source, and a later run with nothing new copies it and draws it again', async () => {
    const [files, good] = [await everyKind(), await everyKind()];
    await updateSaying(good, { edited }, '2026-09-11T10:00:00Z');
    const words = writeInEach(files);
    const first = await updateSaying(withoutCopies(files), { edited }, '2026-09-11T10:00:00Z');
    const drawn = [...good.written.keys()].filter((path) => PAGE.test(path) && !path.includes('/_archive/'));
    const waiting = drawn.filter((path) => files.written.get(path)?.replace(/\nAsk Ben \d+\.\n$/, '') !== good.written.get(path));

    expect(waiting.length).toBeGreaterThan(1);
    expect(exitOf(first)).toBe(EXIT_DONE_WITH_FAILURES);
    expect(waiting.filter((path) => !failedIn(first).some((one) => path.endsWith(`/${one}`)))).toStrictEqual([]);

    const later = await updateSaying(files, { edited }, '2026-09-12T10:00:00Z');
    expect(failedIn(later)).toStrictEqual([]);
    expect(lostIn(files, words)).toStrictEqual([]);
    expect(waiting.filter((path) => files.written.get(path) !== good.written.get(path)?.replaceAll('2026-09-11T10:00:00Z', '2026-09-12T10:00:00Z'))).toStrictEqual([]);
  });

  it('for ever, since another program holds it open, does not stop the notes of its source', async () => {
    const [files, good] = [await everyKind(), await everyKind()];
    await updateSaying(good, { edited }, '2026-09-11T10:00:00Z');
    const isPage = (path: string): boolean => PAGE.test(path);
    const held: Files = {
      ...files,
      writeText: async (path, text) => (isPage(path) ? { ok: false, error: { kind: 'write-failed', path, message: 'held open' } } : files.writeText(path, text)),
    };
    const ran = await updateSaying(held, { edited }, '2026-09-11T10:00:00Z');
    const again = await updateSaying(held, { edited }, '2026-09-12T10:00:00Z');

    expect([exitOf(ran), exitOf(again)]).toEqual([EXIT_DONE_WITH_FAILURES, EXIT_DONE_WITH_FAILURES]);
    const notes = [...good.written.keys()].filter((path) => isNote(path) && !isPage(path) && path !== 'kb/_sync-report.md');
    expect(notes.filter((path) => files.written.get(path) !== good.written.get(path))).toStrictEqual([]);
  });
});
