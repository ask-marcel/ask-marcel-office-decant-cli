import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createNoteTexts } from './note-texts.ts';
import type { NoteTexts } from './note-texts.ts';
import { createOldCopies } from './old-copies.ts';
import type { FilesError } from './ports/files.ts';
import { createRepairs } from './repairs.ts';
import { createWordGuard } from './word-guard.ts';
import type { WordGuard } from './word-guard.ts';

const NOTE = 'kb/Mailbox/threads/t1/a.md';
const OTHER = 'kb/Mailbox/threads/t1/b.md';
const COPY = 'kb/_archive/2026-09-10/Mailbox/threads/t1/a.md';

type World = { readonly disk: FilesFake; readonly texts: NoteTexts; readonly words: WordGuard };

const world = (): World => {
  const disk = createFilesFake();
  const texts = createNoteTexts({ files: disk, kbRoot: 'kb', logger: createLoggerFake(), now: () => 0 });
  const copyOf = createOldCopies({ files: disk, clock: createClockFake('2026-09-10T10:00:00Z'), kbRoot: 'kb', repairs: createRepairs() });
  return { disk, texts, words: createWordGuard({ texts, copyOf, kbRoot: 'kb' }) };
};

const refusal = (path: string): { readonly ok: false; readonly error: FilesError } => ({ ok: false, error: { kind: 'write-failed', path, message: 'held open' } });

const STAYS = 'this page stays as it was, and the next run draws it again: held open';

describe('a page that the disk refused', () => {
  it('is named with its reason when the tool draws it from the others, and so is the report of the whole copy', () => {
    const { words } = world();
    for (const path of ['kb/Mailbox/_index.md', 'kb/_sync-report.md']) words.ended(path, refusal(path));

    expect(words.refusedPages()).toEqual([
      { path: 'Mailbox/_index.md', reason: STAYS },
      { path: '_sync-report.md', reason: STAYS },
    ]);
  });

  it('is not named here when it is a note, which the sync of its source names, nor when it is the report of a source', () => {
    const { words } = world();
    for (const path of [NOTE, 'kb/Mailbox/_sync-report.md', 'kb/To Do/Tasks/2026-09-10/_index.md']) words.ended(path, refusal(path));

    expect(words.refusedPages()).toStrictEqual([]);
  });

  it('is not named any more when a later write of the same run went through', () => {
    const { words } = world();
    words.ended('kb/Mailbox/_index.md', refusal('kb/Mailbox/_index.md'));
    words.ended(NOTE, { ok: true, value: undefined });
    expect(words.refusedPages()).toHaveLength(1);
    words.ended('kb/Mailbox/_index.md', { ok: true, value: undefined });

    expect(words.refusedPages()).toStrictEqual([]);
  });
});

describe('the start of the next source', () => {
  it('leaves no copy and no refused page of the source before', async () => {
    const { texts, words } = world();
    await texts.wrote(OTHER, 'one\n');
    await words.keep(NOTE, 'mine\n');
    await words.keep(OTHER, 'one, and mine\n');
    words.ended('kb/Mailbox/_index.md', refusal('kb/Mailbox/_index.md'));
    expect(words.kept()).toEqual({ changed: [COPY.replace('a.md', 'b.md')], unknown: [COPY] });
    words.restart();

    expect({ kept: words.kept(), refused: words.refusedPages() }).toEqual({ kept: { changed: [], unknown: [] }, refused: [] });
  });
});

describe('a file that is not in the knowledge base', () => {
  it('gets no copy, also when the name of its folder starts with the same letters', async () => {
    for (const path of ['elsewhere/a.md', 'kb-old/Mailbox/a.md']) {
      const { disk, words } = world();

      expect(await words.keep(path, 'mine\n')).toEqual({ ok: true, value: undefined });
      expect([...disk.written.keys()]).toStrictEqual([]);
    }
  });
});

describe('a text that is recorded as the last one of the tool', () => {
  it('is never one that holds words of another note, also when the old note itself is of the tool alone', async () => {
    const { texts, words } = world();
    await texts.wrote(NOTE, 'one\n');
    await words.saw(OTHER, 'mine\n');
    words.carry(NOTE, [OTHER]);
    await words.saw(NOTE, 'one\n');
    await words.wrote(NOTE, 'one\nmine\n');

    expect(await texts.whose(NOTE, 'one\nmine\n')).toBe('changed');
  });

  it('can be the next one again, when the note has the last text of the tool after the one with the other words', async () => {
    const { texts, words } = world();
    await texts.wrote(NOTE, 'one\n');
    await words.saw(OTHER, 'mine\n');
    words.carry(NOTE, [OTHER]);
    await words.wrote(NOTE, 'one\nmine\n');
    await words.saw(NOTE, 'one\n');
    await words.wrote(NOTE, 'two\n');

    expect(await texts.whose(NOTE, 'two\n')).toBe('own');
  });

  it('can be one made of a note that the run read, as soon as that note is of the tool alone', async () => {
    const { texts, words } = world();
    await texts.wrote(NOTE, 'one\n');
    await words.saw(NOTE, 'one, and mine\n');
    await words.saw(NOTE, 'one\n');
    await words.wrote(NOTE, 'two\n');

    expect(await texts.whose(NOTE, 'two\n')).toBe('own');
  });

  it('can be one made of another note in which nobody wrote', async () => {
    const { texts, words } = world();
    await texts.wrote(OTHER, 'one\n');
    await words.saw(OTHER, 'one\n');
    words.carry(NOTE, [OTHER]);
    await words.wrote(NOTE, 'one\n');

    expect(await texts.whose(NOTE, 'one\n')).toBe('own');
  });

  it('is never the one of a note that was moved with the words of a person in it', async () => {
    const { texts, words } = world();
    await texts.wrote(NOTE, 'one\n');
    await words.saw(NOTE, 'one, and mine\n');
    await words.moved(NOTE, OTHER);
    await words.wrote(OTHER, 'two, and mine\n');

    expect(await texts.whose(OTHER, 'two, and mine\n')).toBe('changed');
    expect(await texts.whose(OTHER, 'one\n')).toBe('own');
  });

  it('is never one made of two notes when a person wrote in one of them', async () => {
    const { texts, words } = world();
    await texts.wrote(OTHER, 'one\n');
    await words.saw(OTHER, 'one\n');
    await words.saw('kb/Mailbox/threads/t1/c.md', 'mine\n');
    words.carry(NOTE, [OTHER, 'kb/Mailbox/threads/t1/c.md']);
    await words.wrote(NOTE, 'one\nmine\n');

    expect(await texts.whose(NOTE, 'one\nmine\n')).toBe('unknown');
  });

  it('can be one made of the report of a source, which is no note', async () => {
    const { texts, words } = world();
    await words.saw('kb/Mailbox/_sync-report.md', 'mine\n');
    words.carry(NOTE, ['kb/Mailbox/_sync-report.md']);
    await words.wrote(NOTE, 'one\n');

    expect(await texts.whose(NOTE, 'one\n')).toBe('own');
  });

  it('is not kept for a file that is no note', async () => {
    const { texts, words } = world();
    await words.wrote('kb/Mailbox/_meta/a.jsonl', 'one\n');

    expect(await texts.whose('kb/Mailbox/_meta/a.jsonl', 'one\n')).toBe('unknown');
  });
});
