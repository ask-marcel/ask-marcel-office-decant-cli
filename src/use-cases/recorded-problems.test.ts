import { describe, expect, it } from 'bun:test';
import { emptyGroupState, serializeGroupState, withGroupThread } from '../domain/group-state.ts';
import { problemLines } from '../domain/problem-row.ts';
import { err, ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { diskWithoutBudget, PROBLEM_SOURCES } from '../test-helpers/problem-sources.ts';
import type { ProblemSourceCase } from '../test-helpers/problem-sources.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createConvertFile } from './convert-file.ts';
import type { RecordProblems } from './ports/record-problems.ts';
import type { DriveDeltaPage } from '../domain/drive-item.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncGroup } from './sync-group.ts';
import { createSyncSite } from './sync-site.ts';

const FULL: StepError = { step: 'recordProblems', cause: 'write-failed', message: 'disk full' };

type Row = { readonly source_kind: string; readonly list: string; readonly item: string };

// The rows that a run hands over.
const takeInto = (rows: Row[]): RecordProblems => {
  return async (source) => {
    rows.push(...problemLines('2026-09-09T14:00:00Z', [source]).map((line) => JSON.parse(line) as Row));
    return ok(undefined);
  };
};

const saidOnce = (rows: ReadonlyArray<Row>): ReadonlyArray<Row> => rows.filter((row) => row.list !== 'failed');

// The runs before the one that names the item for the last time.
const untilLastTry = async ({ lastTry, run }: ProblemSourceCase, files: FilesFake): Promise<void> => {
  for (let tried = 1; tried < lastTry; tried += 1) await run(files, {});
};

describe('an item that a run names for the last time', () => {
  for (const source of PROBLEM_SOURCES) {
    it(`has its row on disk before the state of the source is saved: ${source.kind}`, async () => {
      const files = diskWithoutBudget();
      await untilLastTry(source, files);

      const refused = await source.run(files, { recordProblems: async () => err(FULL) });
      const rows: Row[] = [];
      const next = await source.run(files, { recordProblems: takeInto(rows) });

      expect(refused).toEqual(err(FULL));
      expect(next.ok).toBe(true);
      expect(new Set(saidOnce(rows).map((row) => row.source_kind))).toEqual(new Set([source.kind]));
      expect(saidOnce(rows)[0]?.item).toContain('Budget');
    });

    it(`is not named again by the run after it: ${source.kind}`, async () => {
      const files = diskWithoutBudget();
      await untilLastTry(source, files);
      await source.run(files, { recordProblems: takeInto([]) });
      const rows: Row[] = [];
      await source.run(files, { recordProblems: takeInto(rows) });

      expect(saidOnce(rows)).toStrictEqual([]);
    });
  }
});

describe('a thread that left the group, whose note will not move for the third time', () => {
  const ROOT = 'kb/Group inboxes/Northwind';
  const GROUP = { id: 'group-1', name: 'Northwind', mail: 'northwind@example.com' };
  const filed = (id: string): Parameters<typeof withGroupThread>[2] => ({
    ...{ folder: id, conversationIds: [], file: `threads/${id}/note.md`, messageIds: [], lastMessage: '2026-07-20T10:00:00Z', attachments: [], inlineImages: [] },
  });
  const known = serializeGroupState({
    ...withGroupThread(withGroupThread(emptyGroupState(GROUP.id, GROUP.name), 'gone', filed('gone')), 'kept', filed('kept')),
    retry: { gone: { attempts: 2, reason: 'could not be moved aside: write-failed' } },
  });

  // Nothing else is written in this run, so the save at its end is the only one.
  it('has its row on disk before the state is saved', async () => {
    const files = createFilesFake({
      texts: { [`${ROOT}/.sync-state.json`]: known, [`${ROOT}/threads/gone/note.md`]: 'note' },
      failMoveWith: { kind: 'write-failed', path: '', message: 'locked' },
    });
    const sync = createSyncGroup({
      reader: createGroupReaderFake({ threads: { [GROUP.id]: [{ id: 'kept', topic: 'Kept', lastDelivered: '2026-07-20T10:00:00Z', hasAttachments: false }] } }),
      ...{ files, logger: createLoggerFake(), progress: createProgressFake(), clock: createClockFake(), kbRoot: 'kb' },
      renderThreadFor: () => async () => err({ kind: 'transient', message: 'not asked' }),
    });
    const input = { group: GROUP, maxBytes: 1024, dryRun: false, concurrency: 1 };
    const rows: Row[] = [];

    const refused = await sync({ ...input, recordProblems: async () => err(FULL) });
    await sync({ ...input, recordProblems: takeInto(rows) });

    expect(refused).toEqual(err(FULL));
    expect(saidOnce(rows).map((row) => row.list)).toEqual(['given-up']);
  });
});

describe('a site whose second library gives a problem', () => {
  // The last list is what the report of the run has when the site stops there.
  it('names the problems of the first library beside it', async () => {
    const files = diskWithoutBudget();
    const page = (id: string, path: string): DriveDeltaPage => ({
      items: [{ id, name: path, kind: 'file', size: 4096, path, lastModified: '2026-09-08T10:00:00Z', cTag: 'c1', webUrl: '' }],
      skipped: 0,
      deltaLink: 'cursor',
    });
    const reader = createDriveReaderFake({ pages: [page('01A', 'Budget one.docx'), page('01B', 'Budget two.docx')] });
    const deps = { files, reader, logger: createLoggerFake(), progress: createProgressFake(), clock: createClockFake(), kbRoot: 'kb', timezone: 'UTC' };
    const lists: ReadonlyArray<string>[] = [];

    await createSyncSite({ ...deps, convertFile: createConvertFile(deps) })({
      site: { id: 'site-1', name: 'Northwind', webUrl: 'https://tenant.sharepoint.com/sites/X' },
      drives: [
        { id: 'b!one', name: 'Documents' },
        { id: 'b!two', name: 'Contracts' },
      ],
      ...{ maxBytes: 8192, dryRun: false, concurrency: 1 },
      recordProblems: async ({ notes }) => {
        lists.push(notes.failed.map((entry) => entry.path));
        return ok(undefined);
      },
    });

    expect(lists.at(-1)).toEqual([expect.stringContaining('Budget one'), expect.stringContaining('Budget two')]);
  });
});
