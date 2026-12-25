import { describe, expect, it } from 'bun:test';
import type { Result } from '../domain/result.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf } from '../test-helpers/killed-files.ts';
import { FOLDERS, SOURCES, WHOLE, copiesOf, holding, run, worldOf } from '../test-helpers/repair-world.ts';
import type { Files, FilesError } from '../use-cases/ports/files.ts';

const HELD_OPEN: Result<never, FilesError> = { ok: false, error: { kind: 'read-failed', path: '', message: 'the file is open in another program' } };
const FULL: Result<never, FilesError> = { ok: false, error: { kind: 'write-failed', path: '', message: 'the disk is full' } };

const isArchive = (path: string): boolean => path.includes('/_archive/');

type Refusal = { readonly name: string; readonly said: string; readonly over: (files: FilesFake, note: string) => Partial<Files> };

const REFUSALS: ReadonlyArray<Refusal> = [
  {
    name: 'to give the note',
    said: 'the file is open in another program',
    over: (files, note) => ({ readText: async (path) => (path === note && files.written.has(note) ? HELD_OPEN : files.readText(path)) }),
  },
  { name: 'to take a copy', said: 'the disk is full', over: (files) => ({ writeText: async (path, text) => (isArchive(path) ? FULL : files.writeText(path, text)) }) },
  {
    name: 'to take the copy of the note',
    said: 'the disk is full',
    over: (files, note) => ({ writeText: async (path, text) => (isArchive(path) && path.endsWith(note.replace('kb/', '/')) ? FULL : files.writeText(path, text)) }),
  },
  {
    name: 'to save the record',
    said: 'the disk is full',
    over: (files) => ({ writeText: async (path, text) => (path.endsWith('/.sync-state.json') ? FULL : files.writeText(path, text)) }),
  },
];

const REFUSED_DAYS = ['10', '11', '12', '13'];

const onDay = async (files: FilesFake, over: Partial<Files>, day: string): Promise<string> =>
  run({ ...files, ...over }, {}, { ...worldOf(WHOLE), now: `2026-09-${day}T10:00:00Z` });

describe('a note in which somebody had written, when a repair writes it again and the disk refuses', () => {
  for (const { name, said, over } of REFUSALS) {
    for (const source of SOURCES) {
      it(`${name}: it stays as it is and is named on each day, and the next good run copies it and writes it: ${source.name}`, async () => {
        const { files, path, held } = await holding(source, (note) => `${note}\nAsk Ben\n`);
        for (const day of REFUSED_DAYS) {
          await onDay(files, over(files, path), day);
          expect([day, files.written.get(path)]).toEqual([day, held]);
          expect(files.written.get('kb/_sync-report.md')).toContain(said);
        }
        await onDay(files, {}, '14');

        expect(files.written.get(path)).toEndWith('Yes.\n\n> Shall we meet?\n\nAsk Ben\n');
        expect(copiesOf(files)).toContain(held);
        expect(files.written.get('kb/_sync-report.md')).not.toContain(said);
      });
    }
  }
});

const isNote = (path: string): boolean => path.endsWith('.md') && !/\/(?:_index|_sync-report|Agenda)\.md$|\/_archive\//.test(path);

// The same program writes the note of a mail, of a meeting and of a day again on each day on which one of its files is owed.
describe('a line below each note of a source, when the disk refuses one of them on two days', () => {
  for (const source of SOURCES.filter(({ note, ask }) => note !== 'Seats.csv' && note !== 'Old talk' && (note !== 'Talk.msg' || ask.calendar === true))) {
    it(`is in the note or in a copy after each run: ${source.name}`, async () => {
      const { files: start } = await holding(source, (note) => `${note}\nAsk Ben\n`);
      const notes = [...start.written.keys()].filter(isNote);
      for (const path of notes) start.written.set(path, `${start.written.get(path) ?? ''}\nAsk Ann\n`);
      const lost: string[] = [];
      for (const refused of notes) {
        for (const { name, over } of REFUSALS) {
          const files = copyOf(start, FOLDERS);
          for (const day of ['10', '11', '12', '13']) {
            await onDay(files, day < '12' ? over(files, refused) : {}, day);
            if (day < '12' && name === 'to give the note') expect(files.written.get(refused)).toBe(start.written.get(refused) ?? '');
            const gone = notes.filter((path) => files.written.get(path)?.includes('Ask Ann') !== true && !copiesOf(files).includes(start.written.get(path) ?? ''));
            lost.push(...gone.map((path) => `${day}: ${path}, refused ${name}: ${refused}`));
          }
        }
      }
      expect(notes.length).toBeGreaterThan(0);
      expect(lost).toStrictEqual([]);
    }, 60_000);
  }
});
