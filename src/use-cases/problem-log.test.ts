import { describe, expect, it } from 'bun:test';
import type { ProblemSource } from '../domain/problem-row.ts';
import { NO_ACCESS_REASON } from '../domain/report.ts';
import type { ReportEntry, ReportNotes } from '../domain/report.ts';
import { err, ok } from '../domain/result.ts';
import { createOpenProblemLog } from './problem-log.ts';
import type { ProblemLog } from './problem-log.ts';

const PATH = 'kb/_runs/2026-11-17T09-00-02.123Z/problems.jsonl';
const NONE: ReportNotes = { skipped: [], failed: [], givenUp: [], archived: [] };
const REFUSED: ReportEntry = { path: 'Budget.xlsx', reason: NO_ACCESS_REASON };
const BUSY: ReportEntry = { path: 'Plan.docx', reason: 'transient: timeout' };
const chats = (notes: Partial<ReportNotes>): ProblemSource => ({ kind: 'chats', source: 'Chats', notes: { ...NONE, ...notes } });

type Disk = { readonly log: ProblemLog; readonly appends: Array<ReadonlyArray<string>>; full: boolean };

const open = (dryRun = false): Disk => {
  const disk: Disk = {
    appends: [],
    full: false,
    log: createOpenProblemLog({
      kbRoot: 'kb',
      appendText: async (path, text) => {
        if (disk.full) return err({ kind: 'write-failed', path, message: 'disk full' });
        disk.appends.push([
          path,
          ...text.split('\n').map((line) => (line === '' ? '' : `${(JSON.parse(line) as { list: string }).list} ${(JSON.parse(line) as { item: string }).item}`)),
        ]);
        return ok(undefined);
      },
    })({ startedAt: '2026-11-17T09:00:02.123Z', dryRun }),
  };
  return disk;
};

describe('the problem file while the sources of a run write', () => {
  it('takes the rows of each save in the folder of the run, and each row one time', async () => {
    const { log, appends } = open();
    await log.record(chats({ skipped: [REFUSED] }));
    await log.record(chats({ skipped: [REFUSED], failed: [BUSY] }));
    await log.record(chats({ skipped: [REFUSED], failed: [BUSY, { ...BUSY }] }));

    expect(appends).toEqual([
      [PATH, 'no-access Budget.xlsx', ''],
      [PATH, 'failed Plan.docx', ''],
    ]);
    expect(log.lines()).toHaveLength(2);
  });

  // A source hands over all it reported so far at each save: with thousands of entries, making the old ones into lines
  // again would take longer at each save. The rows are the same either way, so this looks at which entries are read.
  it('makes a line only of what is new since the save before', async () => {
    const { log, appends } = open();
    const read: string[] = [];
    const watched = (path: string, reason: string): ReportEntry => ({
      path,
      get reason() {
        read.push(path);
        return reason;
      },
    });
    const skipped = [watched('Budget.xlsx', NO_ACCESS_REASON)];
    const failed = [watched('Plan.docx', BUSY.reason)];
    const gaveUp = [watched('Costs.xlsx', BUSY.reason)];
    await log.record(chats({ skipped, failed, gaveUp }));
    const first = new Set(read.splice(0));
    await log.record(chats({ skipped, failed: [...failed, watched('Notes.docx', BUSY.reason)], gaveUp }));

    expect(first).toEqual(new Set(['Budget.xlsx', 'Plan.docx', 'Costs.xlsx']));
    expect(new Set(read)).toEqual(new Set(['Notes.docx']));
    expect(appends.map((append) => append.slice(1, -1))).toEqual([['failed Plan.docx', 'given-up Costs.xlsx', 'no-access Budget.xlsx'], ['failed Notes.docx']]);
  });

  it('takes an item that failed again when the run gives up on it', async () => {
    const { log, appends } = open();
    await log.record(chats({ failed: [BUSY] }));
    await log.record(chats({ failed: [BUSY], gaveUp: [BUSY] }));

    expect(appends.map((append) => append[1])).toEqual(['failed Plan.docx', 'given-up Plan.docx']);
  });

  it('leaves what is about a whole library or channel to the end of the run, and takes the rest', async () => {
    const { log, appends } = open();
    const [library, channel] = [
      { path: 'Documents', reason: 'busy' },
      { path: 'Planning', reason: NO_ACCESS_REASON },
    ];
    await log.record({ ...chats({ skipped: [REFUSED, channel], failed: [library, BUSY] }), later: [library, channel] });

    expect(appends).toEqual([[PATH, 'failed Plan.docx', 'no-access Budget.xlsx', '']]);
    expect(log.lines()).toHaveLength(2);
  });

  it('stops the source when the disk refuses a row, and takes the row when it is given again', async () => {
    const disk = open();
    disk.full = true;
    const refused = await disk.log.record(chats({ skipped: [REFUSED] }));
    disk.full = false;
    await disk.log.record(chats({ skipped: [REFUSED] }));

    expect(refused).toEqual(err({ step: 'recordProblems', cause: 'write-failed', message: 'disk full' }));
    expect(disk.appends).toEqual([[PATH, 'no-access Budget.xlsx', '']]);
    expect(disk.log.lines()).toHaveLength(1);
  });

  it('writes nothing for a save with no problem, and nothing in a dry run', async () => {
    const wet = open();
    const dry = open(true);
    await wet.log.record(chats({ skipped: [{ path: 'a.zip', reason: 'too large' }] }));
    await dry.log.record(chats({ skipped: [REFUSED] }));

    expect([...wet.appends, ...dry.appends, ...wet.log.lines(), ...dry.log.lines()]).toStrictEqual([]);
  });
});
