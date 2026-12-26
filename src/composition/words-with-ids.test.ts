import { describe, expect, it } from 'bun:test';
import { BUSY, SOURCES, WHOLE, copiesOf, failing, holding, run, worldOf } from '../test-helpers/repair-world.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';

const LIBRARY = SOURCES.filter(({ name }) => name === 'a file of a library');
const WORDS = 'Ask Ben';

// A library of an early version: its notes have no ids, and its record says so.
const withoutIds = (files: FilesFake, state: string, path: string): void => {
  files.written.set(state, (files.written.get(state) ?? '').replace(/"idsStamped": ?true/, '"idsStamped": false'));
  files.written.set(path, (files.written.get(path) ?? '').replaceAll(/^(?:item_id|drive_id): .*\n/gm, ''));
};

describe('a file of a library whose notes have no ids yet, refused on one day and there on the next', () => {
  for (const source of LIBRARY) {
    for (const hasOlder of [false, true]) {
      it(`leaves the words of a person in a copy${hasOlder ? ', also when an older copy without them is there' : ''}`, async () => {
        const { files, path } = await holding(source, (note) => `${note}\n${WORDS}\n`);
        withoutIds(files, source.state, path);
        if (hasOlder) files.written.set(path.replace('kb/', 'kb/_archive/2026-09-05/'), '# An older one\n');
        expect(files.written.get(path)).toContain(WORDS);
        expect(files.written.get(path)).not.toContain('item_id');

        await run(files, {}, { ...failing(source, BUSY), now: '2026-09-10T10:00:00Z' });
        expect(files.written.get(path)).toContain('item_id: i1');
        expect(files.written.get(path)).toContain(WORDS);
        await run(files, {}, { ...worldOf(WHOLE), now: '2026-09-11T10:00:00Z' });

        expect(copiesOf(files).filter((text) => text.includes(WORDS)).length).toBeGreaterThan(0);
      });
    }
  }
});
