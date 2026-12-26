import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createNoteTexts } from './note-texts.ts';
import type { NoteTexts } from './note-texts.ts';

const NOTE = 'kb/Mailbox/threads/t1/a.md';
const RECORD = 'kb/Mailbox/.note-texts.json';

const over = (files: Pick<FilesFake, 'readText' | 'writeText'>, now: () => number = () => 0): NoteTexts =>
  createNoteTexts({ files, kbRoot: 'kb', logger: createLoggerFake(), now });

// A copy in which this tool wrote one text, and saved that.
const saved = async (seed: FilesFakeSeed = {}): Promise<FilesFake> => {
  const files = createFilesFake(seed);
  const texts = over(files);
  await texts.wrote(NOTE, 'one\n');
  await texts.save();
  return files;
};

// How often a record was written.
const counted = (files: FilesFake): { readonly files: FilesFake; readonly writes: string[] } => {
  const writes: string[] = [];
  return {
    writes,
    files: {
      ...files,
      writeText: async (path, text) => {
        writes.push(path);
        return files.writeText(path, text);
      },
    },
  };
};

describe('the text of a note', () => {
  it('is of this tool when a run before wrote it, also with other line ends, and is not when one sign is new', async () => {
    const texts = over(await saved());

    expect(await texts.whose(NOTE, 'one\r\n')).toBe('own');
    expect(await texts.whose(NOTE, 'one.\n')).toBe('changed');
    expect(await texts.whose('kb/Mailbox/threads/t1/b.md', 'one\n')).toBe('unknown');
  });

  it('is the last one only', async () => {
    const files = await saved();
    const texts = over(files);
    await texts.wrote(NOTE, 'two\n');
    await texts.save();

    expect([await over(files).whose(NOTE, 'one\n'), await over(files).whose(NOTE, 'two\n')]).toEqual(['changed', 'own']);
  });

  it('is not known without a record, or with a damaged one, and the next save makes it whole', async () => {
    for (const damage of [undefined, '', '{"version":1,"texts":{"threads/t1/a.md":']) {
      const files = await saved();
      if (damage === undefined) files.written.delete(RECORD);
      else files.written.set(RECORD, damage);
      const texts = over(files);

      expect(await texts.whose(NOTE, 'one\n')).toBe('unknown');
      await texts.wrote(NOTE, 'one\n');
      await texts.save();
      expect(await over(files).whose(NOTE, 'one\n')).toBe('own');
    }
  });

  it('is not known while the disk refuses the record, which stays as it is for the next run', async () => {
    const files = await saved();
    const before = files.written.get(RECORD);
    const texts = over({
      ...files,
      readText: async (path) => ({
        ok: false,
        error: { kind: 'read-failed', path, message: 'held open' },
      }),
    });

    expect(await texts.whose(NOTE, 'one\n')).toBe('unknown');
    await texts.wrote('kb/Mailbox/threads/t1/b.md', 'two\n');
    await texts.save();
    expect(files.written.get(RECORD)).toBe(before);
  });
});

describe('the record of the texts', () => {
  it('is one for each source, and one for the notes above them', async () => {
    const files = createFilesFake();
    const texts = over(files);
    for (const path of [NOTE, 'kb/Teams/Leads/General/a.md', 'kb/_sync-report.md']) await texts.wrote(path, 'one\n');
    await texts.save();

    expect([...files.written.keys()]).toEqual([RECORD, 'kb/Teams/Leads/.note-texts.json', 'kb/.note-texts.json']);
  });

  it('is written at most every ten seconds, at the end, and not at all when nothing is new', async () => {
    let time = 0;
    const { files, writes } = counted(createFilesFake());
    const texts = over(files, () => time);
    for (let at = 0; at < 2500; at += 1) {
      time = at * 10;
      await texts.wrote(`kb/Mailbox/${at}.md`, 'one\n');
    }
    expect(writes).toEqual([RECORD, RECORD]);
    await texts.save();
    await texts.save();
    expect(writes).toHaveLength(3);

    const again = over(files, () => time);
    await again.wrote('kb/Mailbox/1.md', 'one\n');
    await again.save();
    expect(writes).toHaveLength(3);
  });

  it('is saved by a later try when the disk refuses it one time', async () => {
    const files = createFilesFake();
    let isFull = true;
    const texts = over({
      ...files,
      writeText: async (path, text) =>
        isFull
          ? {
              ok: false,
              error: { kind: 'write-failed', path, message: 'full' },
            }
          : files.writeText(path, text),
    });
    await texts.wrote(NOTE, 'one\n');
    await texts.save();
    isFull = false;
    await texts.save();

    expect(await over(files).whose(NOTE, 'one\n')).toBe('own');
  });
});

describe('a note that is not at its place any more', () => {
  it('takes its text along, also into the folder of another source', async () => {
    const files = await saved();
    const texts = over(files);
    await texts.moved(NOTE, 'kb/Teams/Leads/General/a.md');
    await texts.save();

    expect(await over(files).whose('kb/Teams/Leads/General/a.md', 'one\n')).toBe('own');
    expect(files.written.get(RECORD)).not.toContain('a.md');
  });

  it('has its text again when it comes back from the archive, and none when it stays there or was deleted', async () => {
    const back = await saved();
    const first = over(back);
    await first.moved(NOTE, `kb/_archive/2026-09-10/${NOTE.slice(3)}`);
    await first.moved(`kb/_archive/2026-09-10/${NOTE.slice(3)}`, NOTE);
    await first.save();
    expect(await over(back).whose(NOTE, 'one\n')).toBe('own');

    for (const leave of [async (texts: NoteTexts) => texts.moved(NOTE, 'kb/_archive/2026-09-10/a.md'), async (texts: NoteTexts) => texts.removed(NOTE)]) {
      const files = await saved();
      const texts = over(files);
      await leave(texts);
      await texts.save();
      expect(files.written.get(RECORD)).not.toContain('a.md');
      expect([...files.written.keys()]).toEqual([RECORD]);
    }
  });

  it('is known by the text of a new note that takes the place in the same run', async () => {
    const files = await saved();
    const texts = over(files);
    await texts.removed(NOTE);
    await texts.wrote(NOTE, 'two\n');
    await texts.save();

    expect(await over(files).whose(NOTE, 'two\n')).toBe('own');
  });

  it('makes no record of nothing in a folder that is gone, as the one of a renamed plan is', async () => {
    const files = await saved();
    const texts = over(files);
    await texts.moved(NOTE, 'kb/Chats/a.md');
    files.written.delete(RECORD);
    await texts.save();

    expect([...files.written.keys()]).toEqual(['kb/Chats/.note-texts.json']);
  });
});
