import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../src/test-helpers/files-fake.ts';
import type { FilesFake } from '../src/test-helpers/files-fake.ts';
import { BUSY, FOLDERS, MEETING, SOURCES, WHOLE, copiesOf, failing, givenUp, holding, isMarked, run, waiting, withoutMarks, worldOf } from '../src/test-helpers/repair-world.ts';
import type { Source, World } from '../src/test-helpers/repair-world.ts';
import type { Result } from '../src/domain/result.ts';
import type { Files, FilesError } from '../src/use-cases/ports/files.ts';

const refusedWith = (kind: 'read-failed' | 'write-failed', path: string): Result<never, FilesError> => ({ ok: false, error: { kind, path, message: 'the disk refuses' } });

type Refusal = { readonly name: string; readonly over: (files: FilesFake, note: string) => Partial<Files> };

const isAside = (path: string): boolean => path.includes('/_archive/');

// The disk gives the note at each read but one, which is the first, the second and so on.
const atRead = (most: number): Refusal => ({
  name: `to give the note at read ${most}`,
  over: (files, note) => {
    let reads = 0;
    return {
      readText: async (path) => {
        if (path === note) reads += 1;
        return path === note && reads === most ? refusedWith('read-failed', path) : files.readText(path);
      },
    };
  },
});

const REFUSALS: ReadonlyArray<Refusal> = [
  { name: 'to take a copy', over: (files) => ({ writeText: async (path, text) => (isAside(path) ? refusedWith('write-failed', path) : files.writeText(path, text)) }) },
  { name: 'to write the note', over: (files, note) => ({ writeText: async (path, text) => (path === note ? refusedWith('write-failed', path) : files.writeText(path, text)) }) },
  { name: 'to give the note', over: (files, note) => ({ readText: async (path) => (path === note ? refusedWith('read-failed', path) : files.readText(path)) }) },
  ...[1, 2, 3, 4].map(atRead),
];

// A note with only a refusal in it, which nothing but the mark of the repair tells from one of this version.
const heldBy = async (source: Source): Promise<{ readonly files: FilesFake; readonly path: string; readonly held: string }> => {
  const one = await waiting(source);
  const held = `${one.held}\nAsk Ann\n`;
  one.files.written.set(one.path, held);
  return { ...one, held };
};

const WAITING = SOURCES.filter(({ ask }) => ask.siteId === undefined);

// A file that version 0.3.0 gave up, and what somebody wrote under the note of it.
const lost = async (source: Source, own: string): Promise<{ readonly files: FilesFake; readonly path: string; readonly held: string }> => {
  const { files, path } = await holding(source, (note) => `${note} `);
  files.written.clear();
  await run(files, { ...source.ask, command: 'sync' }, failing(source, BUSY));
  files.written.set(source.state, givenUp(files.written.get(source.state) ?? ''));
  const held = `${files.written.get(path) ?? ''}${own}`;
  files.written.set(path, held);
  return { files, path, held };
};

describe('the words in a note that waits for its repair, when the disk refuses', () => {
  for (const { name, over } of REFUSALS) {
    for (const refusedDays of [['10'], ['10', '11', '12', '13']]) {
      for (const source of WAITING) {
        it(`${name} on ${refusedDays.length} days, are in the note or in a copy after each run: ${source.name}`, async () => {
          const { files, path, held } = await heldBy(source);
          const lost: string[] = [];
          for (const day of [...refusedDays, '14', '15']) {
            const refused = refusedDays.includes(day) ? over(files, path) : {};
            await run({ ...files, ...refused }, {}, { ...worldOf(WHOLE), now: `2026-09-${day}T10:00:00Z` });
            if (files.written.get(path) !== held && !copiesOf(files).includes(held)) lost.push(day);
          }

          expect(lost).toStrictEqual([]);
          expect(files.written.get(path)).toContain(WHOLE);
          expect(isMarked(files, source)).toBe(false);
        }, 60_000);
      }
    }
  }
});

// Read 2 is the one that looks for the known reason, here in the only note that gives it. Without it nobody can tell the
// line of the tool from one of a person, so there is one copy when the file comes on that day.
const isInDoubt = (refusal: string, source: Source, comesOn: string): boolean =>
  refusal.endsWith('read 2') && comesOn === '11' && source.note === 'Notes.msg' && source.ask.chats !== true;

// What a day of the source gives: the file, or a refusal that is told in other words on the second day.
const worldOn = (source: Source, day: string, comesOn: string): World => {
  if (day >= comesOn) return { ...worldOf(WHOLE), now: `2026-09-${day}T10:00:00Z` };
  return { ...failing(source, day === '12' ? { kind: 'transient', message: 'other words' } : BUSY), now: `2026-09-${day}T10:00:00Z` };
};

const copiesAt = (files: FilesFake, path: string): ReadonlyArray<string> =>
  [...files.written].flatMap(([copy, text]) => (isAside(copy) && copy.endsWith(path.slice('kb/'.length)) ? [text] : []));

describe('a file that version 0.3.0 gave up, when the disk refuses for two days while the repair works', () => {
  for (const { name, over } of REFUSALS) {
    // A meeting has no note for a file that did not come.
    for (const source of WAITING.filter(({ ask }) => ask.calendar !== true)) {
      for (const comesOn of ['11', '13']) {
        const inDays = async (own: string): Promise<{ readonly unkept: ReadonlyArray<string>; readonly copies: ReadonlyArray<string>; readonly held: string }> => {
          const { files, path, held } = await lost(source, own);
          const unkept: string[] = [];
          for (const day of ['11', '12', '13', '14']) {
            await run({ ...files, ...(day < '13' ? over(files, path) : {}) }, {}, worldOn(source, day, comesOn));
            if (files.written.get(path) !== held && !copiesOf(files).includes(held)) unkept.push(day);
          }
          return { unkept, copies: copiesAt(files, path), held };
        };

        it(`${name}, has one copy with the words of a person, when it comes on day ${comesOn}: ${source.name}`, async () => {
          const { unkept, copies, held } = await inDays('\nAsk Ben\n');
          expect(unkept).toStrictEqual([]);
          expect(copies).toEqual([held]);
        }, 60_000);

        it(`${name}, has no copy when nobody wrote in it, when it comes on day ${comesOn}: ${source.name}`, async () => {
          expect((await inDays('')).copies).toHaveLength(isInDoubt(name, source, comesOn) ? 1 : 0);
        }, 60_000);
      }
    }
  }
});

// A meeting with a mail that 0.3.0 cut, so that all its notes are written again, and a workbook that is as it was.
const withBudget = (talk: string, day: string, changes: ReadonlyArray<{ readonly id: string; readonly removed: boolean }> = []): World => ({
  text: WHOLE,
  now: `2026-09-${day}T10:00:00Z`,
  calendar: {
    changes,
    events: { e1: MEETING },
    attachments: { e1: ['Talk.msg', 'Budget.xlsx'].map((name) => ({ id: name, name, contentType: '', size: 10 })) },
    markdown: { 'Talk.msg': talk, 'Budget.xlsx': '| Item | Cost |\n|---|---|\n| Room | 10 |' },
  },
});

describe('the note of a workbook beside a mail that a repair of a meeting asks for again', () => {
  for (const { name, over } of REFUSALS) {
    it.each([
      ['has the words of a person in it or in a copy', '\nAsk Ann\n'],
      ['has no copy when nobody wrote in it', ''],
    ])(
      `when the disk refuses ${name}, %s`,
      async (_, own) => {
        const files = createFilesFake(FOLDERS);
        const cut = 'Yes.\n\n[Quoted reply chain removed — pass --keep-quoted true to include it]';
        await run(files, { calendar: true, command: 'sync' }, withBudget(cut, '10', [{ id: 'e1', removed: false }]));
        const state = 'kb/Calendar/.sync-state.json';
        files.written.set(state, withoutMarks(files.written.get(state) ?? ''));
        const path = [...files.written.keys()].find((one) => one.endsWith('/Budget.xlsx.md')) ?? '';
        const held = `${files.written.get(path)}${own}`;
        files.written.set(path, held);
        const lostOn: string[] = [];
        for (const day of ['11', '12', '13']) {
          await run({ ...files, ...(day === '11' ? over(files, path) : {}) }, {}, withBudget(WHOLE, day));
          if (files.written.get(path) !== held && !copiesOf(files).includes(held)) lostOn.push(day);
        }

        expect(path).not.toBe('');
        expect(lostOn).toStrictEqual([]);
        expect(copiesAt(files, path)).toEqual(own === '' ? [] : [held]);
      },
      60_000
    );
  }
});
