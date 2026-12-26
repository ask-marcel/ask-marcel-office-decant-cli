import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createNoteTexts } from './note-texts.ts';
import type { NoteTexts } from './note-texts.ts';
import { createOldCopies } from './old-copies.ts';
import type { Files } from './ports/files.ts';
import { createRepairs } from './repairs.ts';
import type { Repairs } from './repairs.ts';
import { withSteadyWrites } from './steady-files.ts';
import { createWordGuard } from './word-guard.ts';
import type { WordGuard } from './word-guard.ts';

const NOTE = 'kb/Mailbox/threads/t1/a.md';
const ofDay = (day: string, body: string): string => `---\ntitle: A\nsynced_at: ${day}\n---\n\n${body}\n`;

// One run in which a repair names the note.
const repairing = (disk: Files): { readonly files: Files; readonly texts: NoteTexts; readonly repairs: Repairs; readonly words: WordGuard } => {
  const [clock, repairs] = [createClockFake('2026-09-10T10:00:00Z'), createRepairs()];
  const texts = createNoteTexts({ files: disk, kbRoot: 'kb', logger: createLoggerFake(), now: () => 0 });
  const words = createWordGuard({ texts, copyOf: createOldCopies({ files: disk, clock, kbRoot: 'kb', repairs }), kbRoot: 'kb' });
  repairs.name([NOTE]);
  return { texts, repairs, words, files: withSteadyWrites(disk, { clock, kbRoot: 'kb', repairs, words }) };
};

const copies = (disk: FilesFake): ReadonlyArray<string> => [...disk.written].filter(([path]) => path.includes('/_archive/')).map(([, text]) => text);

describe('a repair that writes one note more than one time in a run', () => {
  it('makes one copy when the text of one write is the one of before but for the time of the sync', async () => {
    const mine = ofDay('1', 'One.\n\nMy own words.');
    const disk = createFilesFake({ texts: { [NOTE]: mine } });
    const { files } = repairing(disk);
    for (const text of [ofDay('2', 'One.'), ofDay('3', 'One.\n\nTwo.'), ofDay('4', 'One.\n\nTwo.'), ofDay('5', 'One.\n\nThree.')]) await files.writeText(NOTE, text);

    expect(copies(disk)).toEqual([mine]);
    expect(disk.written.get(NOTE)).toContain('Three.\n\nMy own words.');
  });

  it('keeps below the new text what a person saved in between, when nobody had written before', async () => {
    const disk = createFilesFake({ texts: { [NOTE]: ofDay('1', 'One.') }, directories: { 'kb/_archive': ['2026-09-10', '2026-09-10-2'] } });
    const { files } = repairing(disk);
    await files.writeText(NOTE, ofDay('2', 'One.\n\nTwo.'));
    const saved = `${disk.written.get(NOTE)}\nMy own words.\n`;
    disk.written.set(NOTE, saved);
    await files.writeText(NOTE, ofDay('3', 'One.\n\nTwo.\n\nThree.'));

    expect(copies(disk)).toEqual([ofDay('1', 'One.'), saved]);
    expect(disk.written.get(NOTE)).toContain('Three.\n\nMy own words.');
  });

  it('makes one copy when the disk refused the first write', async () => {
    const mine = ofDay('1', 'One.\n\nMy own words.');
    const disk = createFilesFake({ texts: { [NOTE]: mine } });
    let isFull = true;
    const { files } = repairing({
      ...disk,
      writeText: async (path, text) => (isFull && path === NOTE ? { ok: false, error: { kind: 'write-failed', path, message: 'full' } } : disk.writeText(path, text)),
    });
    expect((await files.writeText(NOTE, ofDay('2', 'One.\n\nTwo.'))).ok).toBe(false);
    expect(disk.written.get(NOTE)).toBe(mine);
    isFull = false;
    await files.writeText(NOTE, ofDay('3', 'One.\n\nTwo.'));

    expect(copies(disk)).toEqual([mine]);
    expect(disk.written.get(NOTE)).toContain('Two.\n\nMy own words.');
  });
});

describe('the record of the text that a repair writes', () => {
  it('names it when nobody wrote in the note, and not when the disk refused it', async () => {
    for (const isFull of [false, true]) {
      const disk = createFilesFake({ texts: { [NOTE]: ofDay('1', 'One.') }, ...(isFull ? { failWritesMatching: 'a.md' } : {}) });
      const { files, texts } = repairing(disk);
      const next = ofDay('2', 'One.\n\nTwo.');
      expect((await files.writeText(NOTE, next)).ok).toBe(!isFull);

      expect(await texts.whose(NOTE, next)).toBe(isFull ? 'unknown' : 'own');
    }
  });
});

describe('what a run tells of a copy', () => {
  const COPY = 'kb/_archive/2026-09-10/Mailbox/threads/t1/a.md';
  const mine = ofDay('1', 'One.\n\nMy own words.');

  it('is its place, also when a stopped run made it and told nobody', async () => {
    for (const isThere of [false, true]) {
      const { files, repairs } = repairing(createFilesFake({ texts: { [NOTE]: mine, ...(isThere ? { [COPY]: mine } : {}) } }));
      await files.writeText(NOTE, ofDay('2', 'One.\n\nTwo.'));

      expect(repairs.copies()).toEqual([COPY]);
    }
  });

  it('is nothing when the copy was there and the note stays as it is', async () => {
    const { files, repairs } = repairing(createFilesFake({ texts: { [NOTE]: mine, [COPY]: mine } }));
    await files.writeText(NOTE, ofDay('2', 'One.'));

    expect(repairs.copies()).toStrictEqual([]);
  });

  it('is the place of what a person saved between two writes, also when that copy was there', async () => {
    const saved = ofDay('2', 'One.\n\nSaved in between.');
    const disk = createFilesFake({ texts: { [NOTE]: mine, [COPY]: saved } });
    const { files, words } = repairing(disk);
    await files.writeText(NOTE, ofDay('2', 'One.\n\nTwo.'));
    disk.written.set(NOTE, saved);
    await files.writeText(NOTE, ofDay('3', 'One.\n\nThree.'));

    expect(words.kept().changed).toEqual([COPY]);
  });
});

describe('what the disk refuses', () => {
  it('makes one copy of a card in which nobody wrote, when it refused the text of the converter one time', async () => {
    const card = '---\nattachment_of: t1\nmessage_id: m1\nfilename: Plan.docx\n---\n\n# Plan.docx\n\nThe plan.\n';
    const disk = createFilesFake({ texts: { [NOTE]: card } });
    let isFull = true;
    const { files } = repairing({
      ...disk,
      writeText: async (path, text) => (isFull && path === NOTE ? { ok: false, error: { kind: 'write-failed', path, message: 'full' } } : disk.writeText(path, text)),
    });
    const converted = '---\nsource: contoso\nsynced_at: 2\n---\n\nThe plan.\n';
    expect((await files.writeText(NOTE, converted)).ok).toBe(false);
    isFull = false;
    await files.writeText(NOTE, converted);

    expect(disk.written.get(NOTE)).toBe(converted);
    expect(copies(disk)).toEqual([card]);
  });

  it('is named when it is a page that the tool draws', async () => {
    const { files, words } = repairing(createFilesFake({ failWritesMatching: '_index.md' }));
    await files.writeText('kb/Mailbox/_index.md', '# Mailbox\n');

    expect(words.refusedPages().map(({ path }) => path)).toEqual(['Mailbox/_index.md']);
  });

  it('leaves the text of a note at its place when the note did not move', async () => {
    const to = 'kb/Mailbox/threads/t2/a.md';
    const { files, texts } = repairing(createFilesFake({ failMoveWith: { kind: 'write-failed', path: to, message: 'held open' } }));
    await files.writeText(NOTE, 'one\n');
    expect((await files.move(NOTE, to)).ok).toBe(false);

    expect([await texts.whose(NOTE, 'one\n'), await texts.whose(to, 'one\n')]).toEqual(['own', 'unknown']);
  });
});
