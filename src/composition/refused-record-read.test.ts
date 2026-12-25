import { describe, expect, it } from 'bun:test';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf } from '../test-helpers/killed-files.ts';
import { FOLDERS, SOURCES, WHOLE, copiesOf, holding, run, waiting, worldOf } from '../test-helpers/repair-world.ts';
import type { Source } from '../test-helpers/repair-world.ts';
import type { Files } from '../use-cases/ports/files.ts';

const isNote = (path: string): boolean => path.endsWith('.md') && !/\/(?:_index|_sync-report|Agenda)\.md$|\/_archive\//.test(path);

// A disk that refuses one read of the record, the one at this place, and gives every other one.
const refusingOne = (files: FilesFake, state: string, place: number): { readonly files: Files; readonly reads: () => number } => {
  let reads = 0;
  const readText: Files['readText'] = async (path) => {
    if (path === state) reads += 1;
    return path === state && reads === place ? { ok: false, error: { kind: 'read-failed', path, message: 'the file is open in another program' } } : files.readText(path);
  };
  return { files: { ...files, readText }, reads: () => reads };
};

type Held = Awaited<ReturnType<typeof holding>>;

const withoutForm = (state: string): string => JSON.stringify(JSON.parse(state, (key, value: unknown) => (key === 'form' ? undefined : value)));

const old = async (source: Source): Promise<Held> => {
  const one = await holding(source, (note) => `${note}\nAsk Ben\n`);
  one.files.written.set(source.state, withoutForm(one.files.written.get(source.state) ?? ''));
  return one;
};

// One file of each kind of source is enough, and a library has no card of a repair that waits.
const ONE_EACH = SOURCES.filter(({ note, ask }) => note === 'Notes.msg' || ask.calendar === true);

const RECORDS = [
  { record: 'of version 0.3.0', copied: old, sources: ONE_EACH },
  { record: 'with a repair that waits', copied: waiting, sources: ONE_EACH.filter(({ ask }) => ask.siteId === undefined) },
];

// The one-time repairs and the sync read the record one after the other, and only the repairs name the old notes.
describe('a line below each note of a source, when the disk refuses one read of its record', () => {
  for (const { record, copied, sources } of RECORDS) {
    for (const source of sources) {
      it(`is in the note or in a copy after each run, whichever read it is, for a record ${record}: ${source.name}`, async () => {
        const { files: start } = await copied(source);
        const notes = [...start.written.keys()].filter(isNote);
        for (const path of notes) start.written.set(path, `${start.written.get(path) ?? ''}\nAsk Ann\n`);
        const lost: string[] = [];
        for (let place = 1, reads = place; reads >= place; place += 1) {
          const files = copyOf(start, FOLDERS);
          const refusing = refusingOne(files, source.state, place);
          for (const day of ['10', '11']) {
            await run(day === '10' ? { ...files, ...refusing.files } : files, {}, { ...worldOf(WHOLE), now: `2026-09-${day}T10:00:00Z` });
            const gone = notes.filter((path) => files.written.get(path)?.includes('Ask Ann') !== true && !copiesOf(files).includes(start.written.get(path) ?? ''));
            lost.push(...gone.map((path) => `read ${place}, day ${day}: ${path}`));
          }
          reads = refusing.reads();
        }
        expect(notes.length).toBeGreaterThan(0);
        expect(lost).toStrictEqual([]);
      }, 60_000);
    }
  }
});
