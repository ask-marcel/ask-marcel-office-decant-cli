import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { withNoteGate } from './note-gate.ts';
import { createNoteTexts } from './note-texts.ts';
import type { NoteTexts } from './note-texts.ts';
import { createOldCopies } from './old-copies.ts';
import type { Files } from './ports/files.ts';
import { createRepairs } from './repairs.ts';
import { withSteadyWrites } from './steady-files.ts';
import { createWordGuard } from './word-guard.ts';
import type { WordGuard } from './word-guard.ts';

const NOTE = 'kb/Mailbox/threads/t1/a.md';
const COPY = 'kb/_archive/2026-09-10/Mailbox/threads/t1/a.md';
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const gateOver = (disk: Files): { readonly files: Files; readonly words: WordGuard; readonly texts: NoteTexts } => {
  const texts = createNoteTexts({ files: disk, kbRoot: 'kb', logger: createLoggerFake(), now: () => 0 });
  const copyOf = createOldCopies({ files: disk, clock: createClockFake('2026-09-10T10:00:00Z'), kbRoot: 'kb', repairs: createRepairs() });
  const words = createWordGuard({ texts, copyOf, kbRoot: 'kb' });
  return { texts, words, files: withNoteGate(disk, words) };
};

const copies = (disk: FilesFake): ReadonlyArray<string> => [...disk.written.keys(), ...disk.binary.keys()].filter((path) => path.includes('/_archive/'));

const refusing = (disk: FilesFake, isRefused: (path: string) => boolean): Files => ({
  ...disk,
  writeText: async (path, text) => (isRefused(path) ? { ok: false, error: { kind: 'write-failed', path, message: 'the disk is full' } } : disk.writeText(path, text)),
});

describe('a note that another text takes the place of', () => {
  it('is copied as it was, and not when it holds the last text of this tool or no other text comes', async () => {
    const disk = createFilesFake({ texts: { [NOTE]: 'mine\n' } });
    const { files } = gateOver(disk);
    await files.writeText(NOTE, 'mine\n');
    expect(copies(disk)).toStrictEqual([]);

    disk.written.set(NOTE, 'mine, later\n');
    for (const text of ['one\n', 'two\n']) expect((await files.writeText(NOTE, text)).ok).toBe(true);
    expect([copies(disk), disk.written.get(COPY), disk.written.get(NOTE)]).toEqual([[COPY], 'mine, later\n', 'two\n']);
  });

  it('is copied also when bytes take its place, and the bytes that this tool wrote are not', async () => {
    const disk = createFilesFake({ texts: { [NOTE]: 'mine\n' } });
    const { files } = gateOver(disk);
    expect((await files.writeBytes(NOTE, bytes('one\n'))).ok).toBe(true);
    expect(disk.written.get(COPY)).toBe('mine\n');

    disk.written.set(NOTE, 'one\n');
    await files.writeText(NOTE, 'two\n');
    expect(copies(disk)).toEqual([COPY]);
  });

  it('is copied when it holds bytes that are no text, since what it shows for them can stand for others', async () => {
    const disk = createFilesFake();
    const { files } = gateOver(disk);
    await files.writeBytes(NOTE, new Uint8Array([0xff]));
    disk.written.set(NOTE, '\uFFFD');
    await files.writeText(NOTE, 'two\n');

    expect(copies(disk)).toEqual([COPY]);
  });
});

describe('a note that stays', () => {
  it('is one of which the disk takes no copy, or that it does not give, for a text and for bytes', async () => {
    for (const isRead of [true, false]) {
      const disk = createFilesFake({ texts: { [NOTE]: 'mine\n' } });
      const refused = refusing(disk, (path) => path.includes('/_archive/'));
      const readText: Files['readText'] = async (path) =>
        isRead || path !== NOTE ? disk.readText(path) : { ok: false, error: { kind: 'read-failed', path, message: 'the disk is full' } };
      const { files, texts } = gateOver({ ...refused, readText });
      const answers = [await files.writeText(NOTE, 'one\n'), await files.writeBytes(NOTE, bytes('one\n'))];

      for (const answer of answers) expect(answer).toMatchObject({ ok: false, error: { kind: 'write-failed', message: 'the disk is full' } });
      expect([disk.written.get(NOTE), disk.binary.has(NOTE), copies(disk)]).toEqual(['mine\n', false, []]);
      expect(await texts.whose(NOTE, 'one\n')).toBe('unknown');
    }
  });
});

describe('the lines of a person that a write puts below the new text', () => {
  it('are not taken for those of a later text, when a repair found the note as it wants it and wrote nothing', async () => {
    const mine = '# A\n\nOne.\n\nMy own words.\n';
    const disk = createFilesFake({ texts: { [NOTE]: mine } });
    const { texts, words } = gateOver(disk);
    const [clock, repairs] = [createClockFake('2026-09-10T10:00:00Z'), createRepairs()];
    const files = withSteadyWrites(disk, { clock, kbRoot: 'kb', repairs, words });
    repairs.name([NOTE]);
    await files.writeText(NOTE, '# A\n\nOne.\n');
    expect(disk.written.get(NOTE)).toBe(mine);
    repairs.restart();
    await files.writeText(NOTE, '# A\n\nTwo.\n');

    expect(await texts.whose(NOTE, '# A\n\nTwo.\n')).toBe('own');
    expect(copies(disk).map((path) => disk.written.get(path))).toEqual([mine]);
  });

  it('go with the copy of the old note, so the next write of this run makes no other one, but a next run does', async () => {
    const disk = createFilesFake({ texts: { [NOTE]: 'one\nmine\n' } });
    const { files, words } = gateOver(disk);
    words.holdsWords(NOTE);
    await files.writeText(NOTE, 'two\nmine\n');
    const left = new Map(disk.written);
    await files.writeText(NOTE, 'three\n');
    expect(copies(disk)).toEqual([COPY]);

    const later = createFilesFake({ texts: Object.fromEntries(left) });
    await gateOver(later).files.writeText(NOTE, 'three\n');
    expect(new Set(copies(later).map((path) => later.written.get(path)))).toEqual(new Set(['one\nmine\n', 'two\nmine\n']));
  });

  it('are not in the clean text after it, so that one is known in the next run and gets no copy', async () => {
    const disk = createFilesFake();
    const { files, words, texts } = gateOver(disk);
    words.holdsWords(NOTE);
    await files.writeText(NOTE, 'one\nmine\n');
    await files.writeText(NOTE, 'two\n');
    await texts.save();
    await gateOver(disk).files.writeText(NOTE, 'three\n');

    expect(copies(disk)).toStrictEqual([]);
  });

  it('are not taken for those of a later text, when the write came to nothing', async () => {
    const disk = createFilesFake();
    let isFull = true;
    const { files, words } = gateOver(refusing(disk, (path) => isFull && path === NOTE));
    words.holdsWords(NOTE);
    expect((await files.writeText(NOTE, 'one\nmine\n')).ok).toBe(false);
    isFull = false;
    await files.writeText(NOTE, 'two\n');

    expect(await words.keep(NOTE, 'two\n')).toEqual({ ok: true, value: undefined });
    expect(copies(disk)).toStrictEqual([]);
  });
});

it('a file that is no note goes to the disk as it is, with no look at it', async () => {
  const disk = createFilesFake();
  const looked: string[] = [];
  const readText: Files['readText'] = async (path) => {
    looked.push(path);
    return disk.readText(path);
  };
  const { files } = gateOver({ ...disk, readText });
  const others = ['kb/Mailbox/.sync-state.json', 'kb/Mailbox/_sync-report.md', COPY, 'elsewhere/a.md'];
  for (const path of others) expect((await files.writeText(path, 'one\n')).ok && (await files.writeBytes(path, bytes('one\n'))).ok).toBe(true);

  expect(looked).toStrictEqual([]);
  expect([...disk.written.keys()]).toEqual(others);
});
