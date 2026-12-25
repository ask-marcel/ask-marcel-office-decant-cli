import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { pruneCopy } from '../test-helpers/pruned-copy.ts';
import { NOW, READ_BACK_SOURCES, READ_BACK_TO } from '../test-helpers/read-back-sources.ts';
import type { First } from '../test-helpers/read-back-sources.ts';

const MARK = { prunedBefore: '2026-11-25' };
const EARLIER = '2026-08-01';

const stateOf = (files: FilesFake, path: string): Readonly<Record<string, unknown>> => JSON.parse(files.written.get(path) ?? '{}');

describe('an update with the same first day after a prune', () => {
  for (const { source, path, state, run } of READ_BACK_SOURCES) {
    it(`keeps the mark of the prune in ${source}`, async () => {
      const files = createFilesFake({ texts: { [path]: JSON.stringify({ ...JSON.parse(state), ...MARK }) } });

      expect(await run(files, READ_BACK_TO)).toMatchObject({ ok: true });

      expect(stateOf(files, path)).toMatchObject({ lastRun: NOW, ...MARK });
      expect(stateOf(files, path)).not.toHaveProperty('reachedBack');
    });
  }
});

// Between the day and the prune: Microsoft refused the first request, the run was killed there, or it never
// came to the source, since a source before it stopped the run or the list of its libraries was refused.
const STOPS: ReadonlyArray<readonly [string, First | undefined]> = [
  ['was refused at its first request', 'refuses'],
  ['was killed at its first request', 'killed'],
  ['never came to it', undefined],
];

describe('a prune after an earlier day that no run has read back to yet', () => {
  for (const { source, synced, path, state, run } of READ_BACK_SOURCES) {
    for (const [what, first] of STOPS) {
      it(`is not undone in ${source} when the run with that day ${what}`, async () => {
        const files = createFilesFake({ texts: { [path]: JSON.stringify({ ...JSON.parse(state), pruneOwed: ['kb/old.md'] }) } });
        if (first !== undefined) await run(files, EARLIER, first).catch(() => undefined);
        await pruneCopy(files, synced === undefined ? [] : [synced], EARLIER);
        expect(stateOf(files, path)).toMatchObject(MARK);

        expect(await run(files, EARLIER)).toMatchObject({ ok: true });

        expect(stateOf(files, path)).toMatchObject({ lastRun: NOW, ...MARK });
      });
    }

    it(`sets its own mark in ${source}, and not the later one of a prune before the day was given`, async () => {
      const files = createFilesFake({ texts: { [path]: JSON.stringify({ ...JSON.parse(state), prunedBefore: '2026-11-30', pruneOwed: ['kb/old.md'] }) } });

      await pruneCopy(files, synced === undefined ? [] : [synced], EARLIER);

      expect(stateOf(files, path)).toMatchObject(MARK);
    });

    it(`gives way in ${source} to a day that is given after the prune`, async () => {
      const files = createFilesFake({ texts: { [path]: JSON.stringify({ ...JSON.parse(state), pruneOwed: ['kb/old.md'] }) } });
      await pruneCopy(files, synced === undefined ? [] : [synced], READ_BACK_TO);

      await run(files, EARLIER);

      expect(stateOf(files, path)).not.toHaveProperty('prunedBefore');
    });
  }
});
