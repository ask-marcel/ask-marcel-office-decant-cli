import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf, killedAfter } from '../test-helpers/killed-files.ts';
import { TWINS, choose, updateSaying, wholeCopy, withFolders } from '../test-helpers/whole-copy-world.ts';
import type { Files } from '../use-cases/ports/files.ts';

const DAYS = ['11', '12', '13'] as const;

const updateOn = async (files: Files, day: string): Promise<unknown> => updateSaying(files, { edited: `2026-09-${day}T08:00:00Z` }, `2026-09-${day}T10:00:00Z`);

const isNote = (path: string): boolean => path.endsWith('.md') && !path.includes('/_archive/') && (path === 'kb/_sync-report.md' || !path.endsWith('/_sync-report.md'));

// A copy with another word in each note.
const written = async (): Promise<{ readonly start: FilesFake; readonly words: ReadonlyArray<string> }> => {
  const start = await wholeCopy();
  // The second source of each name is the one that changes on each day.
  for (const { second } of TWINS) await choose(start, second, '2026-09-10T11:00:00Z');
  const paths = [...start.written.keys()].filter(isNote);
  for (const [at, path] of paths.entries()) start.written.set(path, `${start.written.get(path) ?? ''}\nAsk Ben ${at}.\n`);
  return { start, words: paths.map((_, at) => `Ask Ben ${at}.`) };
};

const again = (start: FilesFake): FilesFake => withFolders(copyOf(start));

const lostOn = (files: FilesFake, words: ReadonlyArray<string>): ReadonlyArray<string> => {
  const all = [...files.written.values()].join('\n');
  return words.filter((word) => !all.includes(word));
};

// The disk that refuses one write, the one with this number, and takes each other one.
const refusingOne = (disk: Files, number: number): Files => {
  let writes = 0;
  return {
    ...disk,
    writeText: async (path, text) => {
      writes += 1;
      return writes === number ? { ok: false, error: { kind: 'write-failed', path, message: 'the disk is full' } } : disk.writeText(path, text);
    },
  };
};

const STOPS: ReadonlyArray<{ readonly name: string; readonly stopped: (files: FilesFake, at: number) => Files }> = [
  { name: 'is killed after any of its writes', stopped: (files, at) => ({ ...files, ...killedAfter(files, at).files }) },
  { name: 'has any one of its writes refused', stopped: refusingOne },
];

describe('an update over notes in which somebody wrote', () => {
  for (const { name, stopped } of STOPS) {
    it(`loses no word when it ${name}, also after two more updates with changes`, async () => {
      const { start, words } = await written();
      const whole = again(start);
      const counting = killedAfter(whole, Infinity);
      await updateOn({ ...whole, ...counting.files }, DAYS[0]);

      // So that this does not pass with an update that writes no note again.
      expect([...whole.written.keys()].filter((path) => path.startsWith('kb/_archive/')).length).toBeGreaterThan(10);
      const lost: Array<{ readonly at: number; readonly words: ReadonlyArray<string> }> = [];
      for (let at = 1; at <= counting.writes(); at += 1) {
        const files = again(start);
        await updateOn(stopped(files, at), DAYS[0]).catch(() => undefined);
        for (const day of DAYS.slice(1)) await updateOn(files, day);
        const gone = lostOn(files, words);
        if (gone.length > 0) lost.push({ at, words: gone });
      }
      expect(lost).toStrictEqual([]);
    }, 60_000);
  }

  // A record is only a help to make fewer copies: without a good one there are more, never fewer.
  it('loses no word when the records of the texts are lost, damaged, of another version or refused by the disk', async () => {
    const { start, words } = await written();
    const isRecord = (path: string): boolean => path.endsWith('/.note-texts.json');
    const records = [...start.written.keys()].filter(isRecord);
    expect(records.length).toBeGreaterThan(5);
    for (const text of [undefined, '', '{"version": 1, "tex', '[]', '{"version": 9, "texts": {}}', '\u0000\u0000\u0000']) {
      const files = again(start);
      for (const path of records) {
        if (text === undefined) files.written.delete(path);
        else files.written.set(path, text);
      }
      for (const day of DAYS) await updateOn(files, day);

      expect({ text, lost: lostOn(files, words) }).toEqual({ text, lost: [] });
    }
    const files = again(start);
    const refused: Files = {
      ...files,
      readText: async (path) => (isRecord(path) ? { ok: false, error: { kind: 'read-failed', path, message: 'held open' } } : files.readText(path)),
    };
    for (const day of DAYS) await updateOn(refused, day);

    expect(lostOn(files, words)).toStrictEqual([]);
    expect(records.filter((path) => files.written.get(path) !== start.written.get(path))).toStrictEqual([]);
  });

  it('takes a folder with nothing but such a record for no source, and goes on', async () => {
    const files = await wholeCopy();
    const lone = withFolders(createFilesFake({ texts: { ...Object.fromEntries(files.written), 'kb/Planner/Old name/.note-texts.json': '{"version":1,"texts":{}}' } }));
    const [plain, more] = [await updateOn(again(files), DAYS[0]), await updateOn(lone, DAYS[0])];

    expect(more).toEqual(plain);
  });
});
