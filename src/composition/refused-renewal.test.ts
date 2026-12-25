import { describe, expect, it } from 'bun:test';
import { dirname } from 'node:path/posix';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf } from '../test-helpers/killed-files.ts';
import { COPIED, NEXT_DAY, chooseAll, update, wholeCopy, withFolders } from '../test-helpers/whole-copy-world.ts';
import type { KindOfCopy } from '../test-helpers/whole-copy-world.ts';
import type { Files, FilesError } from '../use-cases/ports/files.ts';
import { EXIT_DONE_WITH_FAILURES, EXIT_STOPPED, exitCodeOf } from './exit-code.ts';

const MADE = await wholeCopy();
await update(MADE);

const WORDS = 'Ask Ben about this.';
const DAY_AFTER = '2026-09-12T10:00:00Z';
const LOCKED = 'EBUSY: locked';

const isNote = (path: string): boolean => path.endsWith('.md') && !/\/_[^/]*\.md$/.test(path);

// The record of one source is cut off, and somebody wrote in each of its notes.
const damaged = ({ folder }: KindOfCopy): FilesFake => {
  const disk = withFolders(copyOf(MADE));
  const state = `${folder}/.sync-state.json`;
  const text = disk.written.get(state) ?? '';
  disk.written.set(state, text.slice(0, Math.floor(text.length * 0.9)));
  for (const [path, note] of [...disk.written]) if (path.startsWith(`${folder}/`) && isNote(path)) disk.written.set(path, `${note.trimEnd()} ${WORDS}\n`);
  return disk;
};

// A disk that refuses one look at a file or a folder, the one at this place, and allows every other one.
const refusingOne = (disk: FilesFake, asked: string, place: number): { readonly files: Files; readonly looks: () => number } => {
  let looks = 0;
  const error: FilesError = { kind: 'read-failed', path: asked, message: LOCKED };
  const isRefused = (path: string): boolean => {
    if (path !== asked) return false;
    looks += 1;
    return looks === place;
  };
  const files: Files = {
    ...disk,
    readText: async (path) => (isRefused(path) ? { ok: false, error } : disk.readText(path)),
    listDirectoryNames: async (path) => (isRefused(path) ? { ok: false, error } : disk.listDirectoryNames(path)),
  };
  return { files, looks: () => looks };
};

const textsOf = (disk: FilesFake): ReadonlyArray<readonly [string, string]> => [
  ...disk.written,
  ...[...disk.binary].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)] as const),
];

const lostIn = (disk: FilesFake, before: FilesFake): ReadonlyArray<string> => {
  const aside = textsOf(disk).flatMap(([path, text]) => (path.startsWith('kb/_archive/') ? [text] : []));
  return [...before.written].flatMap(([path, text]) => (text.includes(WORDS) && disk.written.get(path)?.includes(WORDS) !== true && !aside.includes(text) ? [path] : []));
};

const placesOf = ({ folder }: KindOfCopy): ReadonlyArray<readonly [string, string]> => [
  ['its record', `${folder}/.sync-state.json`],
  ['the file beside its record', `${folder}/.sync-cursor.json`],
  ['the list of the copy', 'kb'],
  ...(dirname(folder) === 'kb' ? [] : [['the list of its kind', dirname(folder)] as const]),
];

describe('a source with a damaged record that a person chooses again, when the disk refuses one look', () => {
  for (const source of COPIED) {
    for (const [what, asked] of placesOf(source)) {
      it(`at ${what}: loses no words of a person and no record, whichever look it is: ${source.name}`, async () => {
        const start = damaged(source);
        const state = `${source.folder}/.sync-state.json`;
        const record = start.written.get(state) ?? '';
        const lost: string[] = [];
        for (let place = 1, looks = place; looks >= place; place += 1) {
          const disk = withFolders(copyOf(start));
          const refusing = refusingOne(disk, asked, place);
          await chooseAll(refusing.files, NEXT_DAY);
          lost.push(...lostIn(disk, start).map((path) => `look ${place}: ${path}`));
          await chooseAll(disk, DAY_AFTER);
          lost.push(...lostIn(disk, start).map((path) => `the run after look ${place}: ${path}`));
          if (!textsOf(disk).some(([path, text]) => path.startsWith('kb/_archive/') && text === record)) lost.push(`look ${place}: the damaged record`);
          looks = refusing.looks();
        }
        expect(lostIn(start, start)).toStrictEqual([]);
        expect([...start.written.values()].some((text) => text.includes(WORDS))).toBe(true);
        expect(lost).toStrictEqual([]);
      }, 60_000);
    }
  }

  it('names what was refused', async () => {
    const [source] = COPIED;
    if (source === undefined) throw new Error('no source');
    const state = `${source.folder}/.sync-state.json`;
    const record = await chooseAll(refusingOne(damaged(source), state, 1).files);
    expect([exitCodeOf(record.outcome), record.shown.includes(`${state} cannot be read (${LOCKED})`)]).toEqual([EXIT_DONE_WITH_FAILURES, true]);

    const list = await chooseAll(refusingOne(damaged(source), 'kb', 1).files);
    expect(exitCodeOf(list.outcome)).toBe(EXIT_STOPPED);
    expect(list.outcome).toMatchObject({ ok: false, error: { step: 'listFolder' } });
  });
});
