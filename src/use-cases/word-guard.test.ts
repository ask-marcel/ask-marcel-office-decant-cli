import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createNoteTexts } from './note-texts.ts';
import { createOldCopies } from './old-copies.ts';
import type { Files } from './ports/files.ts';
import { stampIds } from './stamp-ids.ts';
import { createRepairs } from './repairs.ts';
import type { Repairs } from './repairs.ts';
import { withSteadyWrites } from './steady-files.ts';
import { createWordGuard } from './word-guard.ts';
import type { WordGuard } from './word-guard.ts';

const NOTE = 'kb/Mailbox/threads/t1/a.md';
const COPY = 'kb/_archive/2026-09-10/Mailbox/threads/t1/a.md';

type Run = { readonly files: Files; readonly words: WordGuard; readonly repairs: Repairs; readonly end: () => Promise<void> };

// One run over a copy, as the program wires it.
const runOver = (disk: Files, day = '10'): Run => {
  const [clock, repairs] = [createClockFake(`2026-09-${day}T10:00:00Z`), createRepairs()];
  const texts = createNoteTexts({ files: disk, kbRoot: 'kb', logger: createLoggerFake(), now: () => 0 });
  const words = createWordGuard({ texts, copyOf: createOldCopies({ files: disk, clock, kbRoot: 'kb', repairs }), kbRoot: 'kb' });
  return { words, repairs, end: texts.save, files: withSteadyWrites(disk, { clock, kbRoot: 'kb', repairs, words }) };
};

const wrote = async (disk: Files, text: string, day?: string, path = NOTE): Promise<void> => {
  const run = runOver(disk, day);
  await run.files.writeText(path, text);
  await run.end();
};

const copies = (disk: FilesFake): ReadonlyArray<string> => [...disk.written, ...disk.binary].map(([path]) => path).filter((path) => path.includes('/_archive/'));

const refusing = (disk: FilesFake, isRefused: (path: string) => boolean): Files => ({
  ...disk,
  writeText: async (path, text) => (isRefused(path) ? { ok: false, error: { kind: 'write-failed', path, message: 'the disk is full' } } : disk.writeText(path, text)),
});

describe('an ordinary write over a note', () => {
  it('makes no copy of the last text of this tool, also with the line ends of Windows', async () => {
    const disk = createFilesFake();
    await wrote(disk, 'one\n');
    disk.written.set(NOTE, 'one\r\n');
    await wrote(disk, 'two\n');

    expect(copies(disk)).toStrictEqual([]);
    expect(disk.written.get(NOTE)).toBe('two\n');
  });

  it('copies a note that a person changed, also when only a line was taken out, and says which', async () => {
    const disk = createFilesFake();
    await wrote(disk, 'one\ntwo\n');
    disk.written.set(NOTE, 'one\n');
    const { files, words } = runOver(disk);
    await files.writeText(NOTE, 'one\ntwo\nthree\n');

    expect(disk.written.get(COPY)).toBe('one\n');
    expect(words.kept()).toEqual({ changed: [COPY], unknown: [] });
  });

  it('copies a note of which no record tells, also one with each line of the new text, one time only', async () => {
    const disk = createFilesFake({ texts: { [NOTE]: 'one\n' } });
    const { files, words, end } = runOver(disk);
    await files.writeText(NOTE, 'one\ntwo\n');
    await end();
    await wrote(disk, 'three\n', '11');

    expect(words.kept()).toEqual({ changed: [], unknown: [COPY] });
    expect(copies(disk)).toEqual([COPY]);
  });

  it('leaves the note when the disk takes no copy, and takes the copy of the run before when it did not take the note', async () => {
    const disk = createFilesFake({ texts: { [NOTE]: 'mine\n' } });
    const refused = await runOver(refusing(disk, (path) => path.includes('_archive'))).files.writeText(NOTE, 'new\n');
    expect(refused).toMatchObject({ ok: false, error: { kind: 'write-failed', message: 'the disk is full' } });
    expect(disk.written.get(NOTE)).toBe('mine\n');

    await runOver(refusing(disk, (path) => path === NOTE)).files.writeText(NOTE, 'new\n');
    expect(disk.written.get(NOTE)).toBe('mine\n');
    await wrote(disk, 'new\n');
    expect(copies(disk)).toEqual([COPY]);
    expect(disk.written.get(NOTE)).toBe('new\n');
  });

  it('keeps the record of the old text when the disk does not take the new one, so the next write makes no copy', async () => {
    const disk = createFilesFake();
    await wrote(disk, 'one\n');
    await wrote(
      refusing(disk, (path) => path === NOTE),
      'two\n'
    );
    await wrote(disk, 'three\n');

    expect(copies(disk)).toStrictEqual([]);
    expect(disk.written.get(NOTE)).toBe('three\n');
  });

  it('records nothing when nothing is new but the time of the sync, whose line a person can have changed', async () => {
    const stamped = (value: string): string => `---\nsynced_at: ${value}\n---\n\none\n`;
    const disk = createFilesFake({ texts: { [NOTE]: stamped('ask Ben') } });
    await wrote(disk, stamped('today'));
    expect(disk.written.get(NOTE)).toBe(stamped('ask Ben'));
    await wrote(disk, 'two\n', '11');

    expect(copies(disk).map((path) => disk.written.get(path))).toEqual([stamped('ask Ben')]);
  });

  it('copies a note whose title is the name of the report of a source', async () => {
    for (const path of ['kb/OneNote/Book/Section/_sync-report.md', 'kb/To Do/Tasks/2026-09-10/_sync-report.md']) {
      const disk = createFilesFake({ texts: { [path]: 'mine\n' } });
      await wrote(disk, 'new\n', '10', path);

      expect(copies(disk).map((copy) => disk.written.get(copy))).toEqual(['mine\n']);
    }
  });

  it('copies the note before each of two writes of one run, unless the first text is known as the one of this tool', async () => {
    for (const isRead of [false, true]) {
      const disk = createFilesFake({ texts: { [NOTE]: 'mine\n' } });
      const { files } = runOver(disk);
      if (isRead) await files.readText(NOTE);
      await files.writeText(NOTE, 'of the converter\n');
      await files.writeText(NOTE, 'the card\n');

      expect(copies(disk).map((copy) => disk.written.get(copy))).toEqual(isRead ? ['mine\n', 'of the converter\n'] : ['mine\n']);
    }
  });

  it('copies a text with words of another note again, also in the same run, since no copy has these', async () => {
    const from = 'kb/Mailbox/threads/t1/old.md';
    const disk = createFilesFake({ texts: { [NOTE]: 'mine\n', [from]: 'words of the other\n' } });
    const { files } = runOver(disk);
    await files.readText(from);
    files.carry?.(NOTE, [from]);
    await files.readText(NOTE);
    await files.writeText(NOTE, 'words of the other, taken over\n');
    await files.writeText(NOTE, 'new\n');

    expect(copies(disk).map((copy) => disk.written.get(copy))).toEqual(['mine\n', 'words of the other, taken over\n']);
  });

  it('does not look at a file that is no note, at the report of a source, nor at a copy in the archive', async () => {
    for (const path of ['kb/Mailbox/_meta/a.jsonl', 'kb/Mailbox/_sync-report.md', COPY]) {
      const disk = createFilesFake({ texts: { [path]: 'mine\n' } });
      await wrote(disk, 'new\n', '12', path);

      expect(disk.written.get(path)).toBe('new\n');
      expect([...disk.written.keys()]).toEqual([path]);
    }
  });
});

describe('a repair that writes a note two times', () => {
  const [OLD, FIRST, SECOND] = ['# A\n\nOld line.\n', '# A\n\nOld line.\n\nNew 1.\n', '# A\n\nOld line.\n\nNew 2.\n'];

  it('copies what a person saved between the two writes, also when it held words of a person before', async () => {
    for (const first of [`${OLD}\nMy own words.\n`, OLD]) {
      const disk = createFilesFake({ texts: { [NOTE]: first } });
      const { files, repairs } = runOver(disk);
      repairs.name([NOTE]);
      await files.writeText(NOTE, FIRST);
      const saved = `${disk.written.get(NOTE) ?? ''}\nSaved in between.\n`;
      disk.written.set(NOTE, saved);
      await files.writeText(NOTE, SECOND);

      expect(copies(disk).map((path) => disk.written.get(path))).toContain(saved);
    }
  });

  it('leaves the note when the disk takes no copy of that, and makes one copy when nobody saved in between', async () => {
    const disk = createFilesFake({ texts: { [NOTE]: `${OLD}\nMy own words.\n` } });
    const isFull = { now: false };
    const { files, repairs } = runOver(refusing(disk, (path) => isFull.now && path.includes('_archive')));
    repairs.name([NOTE]);
    await files.writeText(NOTE, FIRST);
    await files.writeText(NOTE, SECOND);
    expect(copies(disk)).toHaveLength(1);

    const saved = `${disk.written.get(NOTE) ?? ''}\nSaved in between.\n`;
    disk.written.set(NOTE, saved);
    isFull.now = true;
    expect(await files.writeText(NOTE, FIRST)).toMatchObject({ ok: false, error: { message: 'the disk is full' } });
    expect(disk.written.get(NOTE)).toBe(saved);
  });
});

describe('a note that a repair names, with words that a person wrote after its last text', () => {
  const ofDay = (body: string): string => `---\ntitle: A\nsynced_at: 1\n---\n\n${body}\n`;
  const EARLIER = COPY.replace('2026-09-10', '2026-09-05');

  // The write of the ids takes the old note over with the words in it, so both texts have them, and each gets a copy.
  for (const { hasEarlier, isNextRun } of [false, true].flatMap((one) => [false, true].map((two) => ({ hasEarlier: one, isNextRun: two })))) {
    it(`has them in a copy, ${hasEarlier ? 'also with an older copy without them' : 'with no copy before'}, when its new text comes ${isNextRun ? 'in the next run' : 'in the same one'}`, async () => {
      const disk = createFilesFake({ directories: { 'kb/_archive': ['2026-09-05'] } });
      await wrote(disk, ofDay('One.'));
      if (hasEarlier) disk.written.set(EARLIER, ofDay('Zero.'));
      disk.written.set(NOTE, ofDay('One.\n\nMy own words.'));
      let one = runOver(disk, '11');
      one.repairs.name([NOTE]);
      expect(await stampIds(one.files, [{ label: 'a', path: NOTE, fields: [['event_id', 'e1']] }])).toStrictEqual([]);
      const safe = one.repairs.safeText(NOTE);
      expect(safe).toBeDefined();
      if (isNextRun) {
        await one.end();
        one = runOver(disk, '12');
        one.repairs.name([NOTE], [], [{ note: NOTE, text: safe ?? '' }]);
      }
      await one.files.writeText(NOTE, ofDay('Two.'));

      expect(disk.written.get(NOTE)).toContain('Two.');
      const [mine, withId] = [ofDay('One.\n\nMy own words.'), ofDay('One.\n\nMy own words.').replace('synced_at: 1', 'synced_at: 1\nevent_id: e1')];
      expect(new Set(copies(disk).map((path) => disk.written.get(path)))).toEqual(new Set([mine, withId, ...(hasEarlier ? [ofDay('Zero.')] : [])]));
      expect(copies(disk)).toHaveLength(hasEarlier ? 3 : 2);
    });
  }
});

describe('a text that can hold the words of a person', () => {
  it('is not recorded when a repair puts them below the new text, so the next write copies them again', async () => {
    const disk = createFilesFake({ texts: { [NOTE]: '# A\n\nOne line of the file.\n\nMy own words.\n' } });
    const { files, repairs, end } = runOver(disk);
    repairs.name([NOTE]);
    await files.writeText(NOTE, '# A\n\nOne line of the file.\n\nAnother part of it.\n');
    await end();
    const both = disk.written.get(NOTE) ?? '';
    expect(both).toContain('Another part of it.\n\nMy own words.');
    await wrote(disk, '# A\n', '11');

    expect(disk.written.get('kb/_archive/2026-09-11/Mailbox/threads/t1/a.md')).toBe(both);
  });

  it('is not recorded when no note was at its place, but the note that it was made of was read before', async () => {
    const [from, disk] = ['kb/Mailbox/threads/t1/old.md', createFilesFake({ texts: { 'kb/Mailbox/threads/t1/old.md': 'one\nMy own words.\n' } })];
    const { files, end } = runOver(disk);
    const held = await files.readText(from);
    files.carry?.(NOTE, [from]);
    await files.writeText(NOTE, `new\n${held.ok ? held.value : ''}`);
    await end();
    const written = disk.written.get(NOTE);
    await wrote(disk, 'two\n', '11');

    expect(copies(disk).map((path) => disk.written.get(path))).toEqual([written]);
  });

  it('is not recorded when it was made of the note itself, moved or not, and is when that one was of this tool alone', async () => {
    for (const { isOwn, isMoved } of [
      { isOwn: false, isMoved: false },
      { isOwn: false, isMoved: true },
      { isOwn: true, isMoved: false },
    ]) {
      const place = isMoved ? 'kb/Mailbox/threads/t2/a.md' : NOTE;
      const disk = createFilesFake();
      await wrote(disk, 'one\n');
      if (!isOwn) disk.written.set(NOTE, 'one\nMy own words.\n');
      const { files, end } = runOver(disk);
      const held = await files.readText(NOTE);
      if (isMoved) await files.move(NOTE, place);
      await files.writeText(place, `new\n${held.ok ? held.value : ''}`);
      await end();
      const [before, written] = [copies(disk).length, disk.written.get(place)];
      await wrote(disk, 'two\n', '11', place);

      expect({ isOwn, isMoved, more: copies(disk).length - before }).toEqual({ isOwn, isMoved, more: isOwn ? 0 : 1 });
      if (!isOwn) expect([...disk.written].filter(([path]) => path.includes('2026-09-11')).map(([, text]) => text)).toEqual([written ?? '']);
    }
  });

  it('is recorded when the run only looked at the old note', async () => {
    const disk = createFilesFake({ texts: { [NOTE]: 'one\n' } });
    const { files, end } = runOver(disk);
    await files.peekText?.(NOTE);
    await files.writeText(NOTE, 'two\n');
    await end();
    await wrote(disk, 'three\n', '11');

    expect(copies(disk)).toEqual([COPY]);
  });
});
