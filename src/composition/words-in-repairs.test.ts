import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf, killedAfter } from '../test-helpers/killed-files.ts';
import { FOLDERS, SOURCES, WHOLE, copiesOf, holding, run, worldOf } from '../test-helpers/repair-world.ts';
import type { Source } from '../test-helpers/repair-world.ts';

// What a repair writes over is in a copy first, whatever the text of the note says of the one who wrote it.
const LATER = { ...worldOf(WHOLE), now: '2026-09-11T10:00:00Z' };
const PAGE = '<html><head><title>Talk</title></head><body><p>Yes.</p><p>Shall we meet?</p></body></html>\n\n[Quoted reply chain removed — pass --keep-quoted true to include it]\n';

const asPage = (note: string): string => note.replace(/(?:Yes\.|<html>)[^]*$/, PAGE);
const inTag = (note: string): string => asPage(note).replace('<p>', '<p title="Ask Ben">');
const inTitle = (note: string): string => asPage(note).replace('>Talk<', '>Ask Ben<');

// Behind each value in the head of the note, one at a time.
const inHead = (note: string): ReadonlyArray<string> => {
  const lines = note.split('\n');
  return lines.slice(1, lines.indexOf('---', 1)).map((_, at) => lines.map((line, place) => (place === at + 1 ? `${line} Ask Ben` : line)).join('\n'));
};

const holdingPage = async (source: Source): ReturnType<typeof holding> => holding(source, (note) => `${asPage(note)}\n`);

const hasWord = (files: FilesFake): boolean => [...files.written].some(([path, text]) => path.endsWith('.md') && text.includes('Ask Ben'));

// Kills a run of `start` after each of its writes, puts a word behind each value in the head of the note `at` that it left,
// and gives the places where the next run lost it.
const lostAfterKills = async (start: FilesFake, at: string, killed: (files: FilesFake) => Promise<unknown>): Promise<ReadonlyArray<string>> => {
  const before = start.written.get(at);
  const counting = killedAfter(copyOf(start, FOLDERS), Infinity);
  await killed({ ...start, ...counting.files });
  const lost: string[] = [];
  for (let last = 1; last < counting.writes(); last += 1) {
    const left = copyOf(start, FOLDERS);
    await killed({ ...left, ...killedAfter(left, last).files }).catch(() => undefined);
    const note = left.written.get(at);
    for (const [place, own] of note === undefined || note === before ? [] : inHead(note).entries()) {
      const files = copyOf(left, FOLDERS);
      files.written.set(at, own);
      await run(files, {}, LATER);
      if (!hasWord(files)) lost.push(`killed after write ${last}, line ${place + 1}`);
    }
  }
  return lost;
};

describe.each(SOURCES.map((source) => [source.name, source] as const))('a note of version 0.3.0 that a repair writes over: %s', (_, source) => {
  it.each([
    ['inside a tag', inTag],
    ['in the title of the page', inTitle],
  ])('is in a copy as it was, with a word %s', async (_place, write) => {
    const { files, path, held } = await holding(source, write);
    await run(files, {}, worldOf(WHOLE));

    expect(files.written.get(path)).toContain('> Shall we meet?');
    expect(files.written.get(path)).not.toContain('Ask Ben');
    expect(copiesOf(files)).toContain(held);
  });

  it('is in a copy as it was, with a word behind a value in its head', async () => {
    const { files: start, path, held } = await holdingPage(source);
    for (const own of inHead(held)) {
      const files = copyOf(start, FOLDERS);
      files.written.set(path, own);
      await run(files, {}, worldOf(WHOLE));

      expect(files.written.get(path) === own || copiesOf(files).includes(own)).toBe(true);
    }
  });

  it('is in one copy when nobody wrote in it, and the next update makes no other one', async () => {
    const { files, path, held } = await holdingPage(source);
    await run(files, {}, worldOf(WHOLE));
    const copies = copiesOf(files);
    expect(copies.filter((text) => text === held)).toHaveLength(1);
    expect(files.written.get(path)).toContain('> Shall we meet?');

    await run(files, {}, LATER);
    expect(copiesOf(files)).toEqual(copies);
  });

  it('stays as it is on a disk that takes no copy, is named, and is written with a copy by the next run', async () => {
    const { files, path, held } = await holding(source, inTag);
    const writeText: FilesFake['writeText'] = async (to, text) =>
      to.includes('/_archive/') ? { ok: false, error: { kind: 'write-failed', path: to, message: 'the disk is full' } } : files.writeText(to, text);
    await run({ ...files, writeText }, {}, worldOf(WHOLE));
    expect(files.written.get(path)).toBe(held);
    expect(files.written.get('kb/_sync-report.md')).toContain('the disk is full');

    await run(files, {}, LATER);
    expect(files.written.get(path)).toContain('> Shall we meet?');
    expect(copiesOf(files)).toContain(held);
  });

  it('is in a copy as it was when the first update is killed after any of its writes, with one run after it', async () => {
    const { files: start, held } = await holding(source, inTag);
    const counting = killedAfter(copyOf(start, FOLDERS), Infinity);
    await run({ ...start, ...counting.files }, {}, worldOf(WHOLE));

    expect(counting.writes()).toBeGreaterThan(3);
    const lost: number[] = [];
    for (let last = 1; last < counting.writes(); last += 1) {
      const files = copyOf(start, FOLDERS);
      await run({ ...files, ...killedAfter(files, last).files }, {}, worldOf(WHOLE)).catch(() => undefined);
      await run(files, {}, LATER);
      if (!copiesOf(files).includes(held)) lost.push(last);
    }
    expect(lost).toStrictEqual([]);
  });

  it('keeps a word behind a value in its head that somebody wrote after a killed first update', async () => {
    const { files, path } = await holdingPage(source);

    expect(await lostAfterKills(files, path, async (disk) => run(disk, {}, worldOf(WHOLE)))).toStrictEqual([]);
  });

  it('keeps such a word also in a note of this version, after a killed first command', async () => {
    const { path } = await holdingPage(source);
    const first = { ...worldOf(WHOLE, [{ id: 'e1', removed: false }]) };

    expect(await lostAfterKills(createFilesFake(FOLDERS), path, async (disk) => run(disk, { ...source.ask, command: 'sync' }, first))).toStrictEqual([]);
  });
});
