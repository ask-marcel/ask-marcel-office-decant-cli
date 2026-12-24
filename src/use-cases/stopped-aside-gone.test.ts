import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { ok } from '../domain/result.ts';
import { depsOf } from '../test-helpers/ask-again-sources.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createListReaderFake } from '../test-helpers/list-reader-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createPeopleReaderFake } from '../test-helpers/people-reader-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { stoppedOn } from '../test-helpers/stopped-note.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import { createSyncLists } from './sync-lists.ts';
import { createSyncNotebook } from './sync-notebook.ts';
import { createSyncPeople } from './sync-people.ts';
import { createSyncPlan } from './sync-plan.ts';

const NEXT = '2026-09-14T06:00:00Z';

const PLAN = { id: 'p1', title: 'Offsite', groupId: 'g1' };
const NOTEBOOK = { id: 'nb', name: 'Notes', webUrl: '', site: { id: 's1', name: 'Contoso' } };
const JOHN = { id: 'john', name: 'John Roe', title: '', department: '', email: '', phones: [], office: '', enabled: true, member: true, manager: undefined };

type Gone = { readonly source: string; readonly note: string; readonly run: (files: FilesFake, recordChanges: RecordChanges) => Promise<unknown> };

const quiet = (files: FilesFake): ReturnType<typeof depsOf> => depsOf({ files, now: NEXT, refused: false, first: false });

// The sources that let a note go only when its item is gone, or has another place: here it is gone.
const GONE: ReadonlyArray<Gone> = [
  {
    source: 'an event that cannot be read',
    note: 'Offsite.md',
    run: async (files, recordChanges) =>
      createSyncCalendar({ ...quiet(files), reader: createCalendarReaderFake({ changes: [{ id: 'a', removed: true }] }) })({ dryRun: false, concurrency: 1, recordChanges }),
  },
  {
    source: 'a SharePoint list that the disk refuses',
    note: 'Issues.md',
    run: async (files, recordChanges) =>
      createSyncLists({ ...quiet(files), reader: createListReaderFake({ lists: { s1: [] } }) })({
        site: { id: 's1', name: 'Contoso' },
        dryRun: false,
        concurrency: 1,
        recordChanges,
      }),
  },
  {
    source: 'a page of a notebook',
    note: 'Kick-off.md',
    run: async (files, recordChanges) =>
      createSyncNotebook({ ...quiet(files), reader: createNotebookReaderFake({ sections: { nb: [] } }) })({ notebook: NOTEBOOK, dryRun: false, concurrency: 1, recordChanges }),
  },
  {
    source: 'a Planner task that the disk refuses',
    note: 'Book.md',
    run: async (files, recordChanges) =>
      createSyncPlan({ ...quiet(files), reader: createPlanReaderFake({ plans: [PLAN], buckets: { p1: [] }, tasks: { p1: [] } }) })({
        plan: PLAN,
        dryRun: false,
        concurrency: 1,
        recordChanges,
      }),
  },
  {
    source: 'a page of a person that the disk refuses',
    note: 'Jane Doe.md',
    run: async (files, recordChanges) =>
      createSyncPeople({
        ...quiet(files),
        reader: createPeopleReaderFake({ members: { t1: [{ userId: 'john', name: 'John Roe' }] }, profiles: { john: JOHN } }),
        teams: { listTeams: async () => ok([{ id: 't1', name: 'All' }]) },
      })({ dryRun: false, concurrency: 1, recordChanges }),
  },
];

describe('the row of an item that is gone, when its note was under the archive already', () => {
  for (const { source, note, run } of GONE) {
    const rowOf = async (day: string): Promise<Change | undefined> => {
      const rows: Change[] = [];
      const { files } = await stoppedOn(source, note, day);
      await run(files, async (changes) => {
        rows.push(...changes);
        return ok(undefined);
      });
      return rows.find((row) => row.kind === 'removed');
    };

    it(`${source}: names the copy that went there after the last save, and no older one`, async () => {
      const after = await rowOf('2026-09-12');
      const older = await rowOf('2026-09-09');

      expect(after?.archivePath).toEndWith(`/${note}`);
      expect(after?.archivePath).toStartWith('_archive/2026-09-12/');
      expect(older?.kind).toBe('removed');
      expect(older?.archivePath).toBeUndefined();
    });
  }
});
