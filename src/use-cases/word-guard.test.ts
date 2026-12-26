import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createNoteTexts } from './note-texts.ts';
import { createOldCopies } from './old-copies.ts';
import type { Files } from './ports/files.ts';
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

  it('records nothing when nothing is new but the time of the sync, whose line a person can have changed', async () => {
    const stamped = (value: string): string => `---\nsynced_at: ${value}\n---\n\none\n`;
    const disk = createFilesFake({ texts: { [NOTE]: stamped('ask Ben') } });
    await wrote(disk, stamped('today'));
    expect(disk.written.get(NOTE)).toBe(stamped('ask Ben'));
    await wrote(disk, 'two\n', '11');

    expect(copies(disk).map((path) => disk.written.get(path))).toEqual([stamped('ask Ben')]);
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
