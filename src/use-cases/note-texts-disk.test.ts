import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createNoteTexts } from './note-texts.ts';
import type { NoteTexts, NoteTextsDeps } from './note-texts.ts';

const NOTE = 'kb/Mailbox/threads/t1/a.md';
const RECORD = 'kb/Mailbox/.note-texts.json';
const ARCHIVED = 'kb/_archive/2026-09-10/Mailbox/threads/t1/a.md';

const over = (files: NoteTextsDeps['files'], more: Partial<NoteTextsDeps> = {}): NoteTexts =>
  createNoteTexts({ files, kbRoot: 'kb', logger: createLoggerFake(), now: () => 0, ...more });

const saved = async (): Promise<FilesFake> => {
  const files = createFilesFake();
  const texts = over(files);
  await texts.wrote(NOTE, 'one\n');
  await texts.save();
  return files;
};

describe('what the log says of the record', () => {
  it('is nothing for one that is not there yet', async () => {
    const logger = createLoggerFake();
    const texts = over(createFilesFake(), { logger });
    await texts.wrote(NOTE, 'one\n');
    await texts.save();

    expect(logger.calls).toStrictEqual([]);
  });

  it('is its path when the disk does not give it, and the cause when the disk does not take it', async () => {
    const [unread, unsaved] = [createLoggerFake(), createLoggerFake()];
    await over(createFilesFake({ failReadWith: { kind: 'read-failed', path: RECORD, message: 'held open' } }), { logger: unread }).whose(NOTE, 'one\n');
    const texts = over(createFilesFake({ failWriteWith: { kind: 'write-failed', path: RECORD, message: 'full' } }), { logger: unsaved });
    await texts.wrote(NOTE, 'one\n');
    await texts.save();

    expect(unread.calls).toEqual([{ level: 'warn', event: 'note-texts.unread', meta: { path: RECORD } }]);
    expect(unsaved.calls).toEqual([{ level: 'warn', event: 'note-texts.unsaved', meta: { path: RECORD, cause: 'write-failed' } }]);
  });
});

describe('the time between two saves', () => {
  it('counts from the last save, and a save comes after ten seconds and not before', async () => {
    let time = 5000;
    const files = createFilesFake();
    const texts = over(files, { now: () => time });
    const savesAt = async (at: number): Promise<number> => {
      time = at;
      await texts.wrote(NOTE, `${at}\n`);
      return files.writeLog.length;
    };

    expect([await savesAt(5000), await savesAt(14_999), await savesAt(15_000), await savesAt(24_999), await savesAt(25_000)]).toEqual([0, 0, 1, 1, 2]);
  });
});

describe('a note that leaves its place', () => {
  it('is known until the end of the source, so a run that is stopped before loses nothing', async () => {
    const texts = over(await saved());
    await texts.removed(NOTE);
    expect(await texts.whose(NOTE, 'one\n')).toBe('own');
    await texts.save();

    expect(await texts.whose(NOTE, 'one\n')).toBe('unknown');
  });

  it('makes no record under the archive, nor in a folder outside the knowledge base', async () => {
    for (const place of [ARCHIVED, 'kb-old/Mailbox/a.md']) {
      const files = await saved();
      const texts = over(files);
      await texts.moved(NOTE, place);
      await texts.removed(place);
      await texts.save();

      expect([...files.written.keys()]).toEqual([RECORD]);
    }
  });

  it('is another one than a file outside the knowledge base whose name ends the same', async () => {
    for (const outside of ['xx/Mailbox/threads/t1/a.md', 'kb-Mailbox/threads/t1/a.md']) {
      const files = await saved();
      const texts = over(files);
      await texts.moved(outside, 'kb/Mailbox/threads/t1/b.md');
      await texts.removed(outside);
      await texts.save();

      expect(await texts.whose(NOTE, 'one\n')).toBe('own');
      expect(await texts.whose('kb/Mailbox/threads/t1/b.md', 'one\n')).toBe('unknown');
    }
  });

  it('gives no text to the place where it comes, when no record tells of it', async () => {
    const files = await saved();
    const texts = over(files);
    await texts.moved('kb/Mailbox/threads/t1/b.md', 'kb/Mailbox/threads/t1/c.md');
    await texts.save();

    expect(await over(files).whose('kb/Mailbox/threads/t1/c.md', 'one\n')).toBe('unknown');
    expect(files.writeLog).toEqual([RECORD]);
  });

  it('leaves a record of nothing where one was, so the old text does not come back', async () => {
    const files = await saved();
    const texts = over(files);
    await texts.removed(NOTE);
    await texts.save();

    expect(files.written.get(RECORD)).toBe('{"version":1,"texts":{}}\n');
  });

  it('leaves that record also when the disk does not say whether one is there', async () => {
    const files = await saved();
    let isHeld = false;
    const texts = over({
      ...files,
      readText: async (path) => (isHeld ? { ok: false, error: { kind: 'read-failed', path, message: 'held open' } } : files.readText(path)),
    });
    await texts.removed(NOTE);
    isHeld = true;
    await texts.save();

    expect(files.written.get(RECORD)).toBe('{"version":1,"texts":{}}\n');
  });
});
