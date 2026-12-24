import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { depsOf } from '../test-helpers/ask-again-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createSyncGroup } from './sync-group.ts';
import type { SourceRun } from './sync-site.ts';

const FIRST_POST = '2026-09-08T09:00:00Z';
const LATER_POST = '2026-09-10T11:00:00Z';

type Ran = SourceRun & { readonly asked: number };

// One run of a group whose only thread is refused each time. No thread is on the disk, so nothing but
// its entry in the state says that it was asked for already.
const groupRun = async (files: FilesFake, now: string, lastDelivered = FIRST_POST): Promise<Ran> => {
  let asked = 0;
  const threads = { g1: [{ id: 't1', topic: 'Budget', lastDelivered, hasAttachments: false }] };
  const outcome = await createSyncGroup({
    ...depsOf({ files, now, refused: true, first: false }),
    reader: createGroupReaderFake({ threads }),
    renderThreadFor: () => async () => {
      asked += 1;
      return err({ kind: 'transient', message: 'Graph is busy' });
    },
  })({ group: { id: 'g1', name: 'Finance', mail: 'finance@example.com' }, dryRun: false, concurrency: 1, maxBytes: 1024 });
  if (!outcome.ok) throw new Error(outcome.error.message);
  return { ...outcome.value, asked };
};

const givenUp = async (): Promise<FilesFake> => {
  const files = createFilesFake();
  for (const hour of ['06', '08', '10']) await groupRun(files, `2026-09-10T${hour}:00:00Z`);
  return files;
};

describe('a thread of a group inbox that was never filed and was refused in three runs', () => {
  it('is left alone for the rest of the day, and the run has no failure', async () => {
    const later = await groupRun(await givenUp(), '2026-09-10T12:00:00Z');

    expect(later.asked).toBe(0);
    expect(later.summary.failed).toBe(0);
    expect(later.notes.gaveUp).toBeUndefined();
  });

  it('is asked for one time on each later day, and named each time', async () => {
    const files = await givenUp();
    const runs: Ran[] = [];
    for (const now of ['2026-09-11T06:00:00Z', '2026-09-11T08:00:00Z', '2026-09-12T06:00:00Z']) runs.push(await groupRun(files, now));

    expect(runs.map((run) => run.asked)).toEqual([1, 0, 1]);
    expect(runs.map((run) => run.notes.gaveUp?.length ?? 0)).toEqual([1, 0, 1]);
  });

  it('is asked for again on the same day when it has a new post, one time', async () => {
    const files = await givenUp();

    const withPost = await groupRun(files, '2026-09-10T12:00:00Z', LATER_POST);
    const after = await groupRun(files, '2026-09-10T14:00:00Z', LATER_POST);

    expect(withPost.asked).toBe(1);
    expect(withPost.notes.gaveUp).toEqual([{ path: 'thread Budget', reason: 'Graph is busy' }]);
    expect(after.asked).toBe(0);
  });
});
