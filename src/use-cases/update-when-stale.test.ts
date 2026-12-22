import { describe, expect, it } from 'bun:test';
import { pickerView } from '../composition/picker-view.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { Change } from '../domain/change-row.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { RunFailure, RunSyncInput } from './run-sync.ts';
import type { SourceRun } from './sync-site.ts';
import { createUpdateWhenStale } from './update-when-stale.ts';
import { createOpenChangeLog } from './change-log.ts';
import { createWriteProblemFile } from './problem-file.ts';
import type { UpdateInput } from './update-when-stale.ts';

const RECORD = 'kb/.last-update.json';
const NOW = '2026-11-12T07:00:00.000Z';
const UPDATE: UpdateInput = { command: 'update', driveIds: [], maxBytes: 1, concurrency: 4, dryRun: false };
const run = (failed: number): SourceRun => ({
  id: 'mailbox',
  kind: 'mailbox',
  source: 'Mailbox',
  summary: { converted: 1, moved: 0, archived: 0, skipped: 0, failed, queued: 0 },
  notes: { skipped: [], failed: [], givenUp: [], archived: [] },
});
const CLEAN: Result<ReadonlyArray<SourceRun>, RunFailure> = ok([run(0)]);

type Updated = {
  readonly outcome: Result<ReadonlyArray<SourceRun>, RunFailure>;
  readonly ran: ReadonlyArray<RunSyncInput>;
  readonly kept: string | undefined;
  readonly shown: ReadonlyArray<string>;
  readonly changes: string | undefined;
  readonly problems: string | undefined;
  readonly removed: ReadonlyArray<string>;
  readonly logged: LoggerFake['calls'];
};

const CHANGES = 'kb/_runs/2026-11-12T07-00-00.000Z/changes.jsonl';
const PROBLEMS = 'kb/_runs/2026-11-12T07-00-00.000Z/problems.jsonl';

const update = async (
  input: UpdateInput,
  seed: {
    lastAt?: string;
    outcome?: Result<ReadonlyArray<SourceRun>, RunFailure>;
    // The rows the run records as it goes, before it ends with `outcome`.
    records?: ReadonlyArray<Change>;
    folders?: ReadonlyArray<string>;
    failRecordWrite?: boolean;
  } = {}
): Promise<Updated> => {
  const files = createFilesFake({
    texts: seed.lastAt === undefined ? {} : { [RECORD]: `{"at":"${seed.lastAt}"}` },
    directories: { 'kb/_runs': seed.folders ?? [] },
    ...(seed.failRecordWrite === true ? { failWritesMatching: '.last-update.json' } : {}),
  });
  const prompt = createPromptFake();
  const logger = createLoggerFake();
  const removed: string[] = [];
  const ran: RunSyncInput[] = [];
  const updateWhenStale = createUpdateWhenStale({
    runSync: async (given) => {
      ran.push(given);
      if (seed.records !== undefined) await given.recordChanges?.(seed.records);
      return seed.outcome ?? CLEAN;
    },
    files,
    clock: createClockFake(NOW),
    logger,
    prompt,
    view: pickerView,
    kbRoot: 'kb',
    openChangeLog: createOpenChangeLog({
      appendText: async (path, text) => files.writeText(path, (files.written.get(path) ?? '') + text),
      files,
      removeFolder: async (path) => {
        removed.push(path);
        return ok(undefined);
      },
      logger: createLoggerFake(),
      kbRoot: 'kb',
    }),
    writeProblems: createWriteProblemFile({ files, logger: createLoggerFake(), kbRoot: 'kb' }),
  });
  const outcome = await updateWhenStale(input);
  return {
    outcome,
    ran,
    kept: files.written.get(RECORD),
    shown: prompt.shown,
    changes: files.written.get(CHANGES),
    problems: files.written.get(PROBLEMS),
    removed,
    logged: logger.calls,
  };
};

describe('skipping an update that ran a short time ago', () => {
  it('an update asked with a max age of 60 minutes, 12 minutes after the last one, syncs nothing and says when the last one ran', async () => {
    const { outcome, ran, kept, shown } = await update({ ...UPDATE, maxAgeMinutes: 60 }, { lastAt: '2026-11-12T06:48:00.000Z' });
    expect(outcome).toEqual(ok([]));
    expect(ran).toHaveLength(0);
    expect(kept).toBe('{"at":"2026-11-12T06:48:00.000Z"}');
    expect(shown).toEqual(['The last update started 12 min ago, within --max-age 60: nothing to do.']);
  });

  it('an update asked with a max age of 60 minutes, 61 minutes after the last one, syncs everything and keeps the time it started', async () => {
    const { outcome, ran, kept } = await update({ ...UPDATE, maxAgeMinutes: 60 }, { lastAt: '2026-11-12T05:59:00.000Z' });
    expect(outcome).toEqual(CLEAN);
    expect(ran).toHaveLength(1);
    expect(kept).toContain(`"at": "${NOW}"`);
  });

  it('an update with a max age and no record of an earlier update syncs everything', async () => {
    const { ran, kept } = await update({ ...UPDATE, maxAgeMinutes: 60 });
    expect(ran).toHaveLength(1);
    expect(kept).toContain(`"at": "${NOW}"`);
  });

  // A clock set back, or a record edited by hand, must not turn every update after it off.
  it('a record whose time is in the future does not count as fresh, and the update runs', async () => {
    const { ran } = await update({ ...UPDATE, maxAgeMinutes: 60 }, { lastAt: '2026-11-12T08:00:00.000Z' });
    expect(ran).toHaveLength(1);
  });

  it('an update with no max age always runs and keeps the time it started, so a scheduled run feeds a later check', async () => {
    const { ran, kept } = await update(UPDATE, { lastAt: '2026-11-12T06:59:00.000Z' });
    expect(ran).toHaveLength(1);
    expect(kept).toContain(`"at": "${NOW}"`);
  });

  // A source that fails on every run would otherwise turn the skip off for good.
  it('an update that ends with failed items still keeps its time', async () => {
    const { kept } = await update(UPDATE, { outcome: ok([run(1)]) });
    expect(kept).toContain(`"at": "${NOW}"`);
  });

  it('an update that stops, as when the sign-in lapsed, keeps nothing', async () => {
    const { kept } = await update(UPDATE, { outcome: err({ step: 'listFolders', cause: 'auth', message: 'sign in again' }) });
    expect(kept).toBeUndefined();
  });

  it('a dry run keeps nothing', async () => {
    expect((await update({ ...UPDATE, dryRun: true })).kept).toBeUndefined();
  });

  it('an update keeps its start time both as the last full update and as the last run', async () => {
    const { kept } = await update(UPDATE, { lastAt: '2026-11-12T06:00:00.000Z' });
    expect(JSON.parse(kept ?? '{}')).toEqual({ at: NOW, last_run: NOW });
  });

  // A named run syncs a part of the sources, so a later update with --max-age must not take it for a full one.
  it('a named run that finished keeps the time of the last full update and writes its own start as the last run', async () => {
    const { kept } = await update({ ...UPDATE, command: 'sync', mailbox: true }, { lastAt: '2026-11-12T06:00:00.000Z' });
    expect(JSON.parse(kept ?? '{}')).toEqual({ at: '2026-11-12T06:00:00.000Z', last_run: NOW });
  });

  // Kept as a full one, it would make the next `update --max-age` skip the sources this one left out.
  it('an update of some kinds of source is the last run only, and one that found none of them keeps nothing', async () => {
    const mailOnly = await update({ ...UPDATE, scope: { only: ['mailbox'] } }, { lastAt: '2026-11-12T01:00:00.000Z' });
    const noPeople = await update({ ...UPDATE, scope: { skip: ['people'] } }, { lastAt: '2026-11-12T01:00:00.000Z' });
    const none = await update({ ...UPDATE, scope: { only: ['plan'] } }, { outcome: ok([]) });

    expect(JSON.parse(mailOnly.kept ?? '{}')).toEqual({ at: '2026-11-12T01:00:00.000Z', last_run: NOW });
    expect(JSON.parse(noPeople.kept ?? '{}')).toEqual({ at: '2026-11-12T01:00:00.000Z', last_run: NOW });
    expect(none.kept).toBeUndefined();
  });

  // The max age is read against the last full update, which an update of some kinds never moves.
  it('an update of some kinds with a max age does nothing soon after a full update, and runs each time after an older one', async () => {
    const some = { ...UPDATE, scope: { only: ['mailbox' as const] }, maxAgeMinutes: 60 };
    const soon = await update(some, { lastAt: '2026-11-12T06:48:00.000Z' });
    const later = await update(some, { lastAt: '2026-11-12T01:00:00.000Z' });

    expect(soon.ran).toHaveLength(0);
    expect(later.ran).toHaveLength(1);
    expect(JSON.parse(later.kept ?? '{}')).toEqual({ at: '2026-11-12T01:00:00.000Z', last_run: NOW });
  });

  it('a sync that quit at the picker, with no source run, keeps nothing', async () => {
    expect((await update({ ...UPDATE, command: 'sync' }, { outcome: ok([]) })).kept).toBeUndefined();
  });
});

const newThread: Change = { sourceKind: 'mailbox', source: 'Mailbox', key: 'a3f9c1e0d2', kind: 'added', what: ['new_message'], who: 'other' };

describe('the change file of a run', () => {
  it('an update that changed something writes its rows and shows the path of the file as its last line', async () => {
    const { changes, shown } = await update(UPDATE, { records: [newThread] });
    expect(changes).toContain('"key":"a3f9c1e0d2"');
    expect(shown.at(-1)).toBe(`changes: ${CHANGES}`);
  });

  it('an update that stopped after the mailbox keeps the rows the mailbox recorded and shows the line', async () => {
    const stopped = err({ step: 'listFolders', cause: 'auth', message: 'sign in again', ran: [run(0)] });
    const { changes, shown, kept } = await update(UPDATE, { records: [newThread], outcome: stopped });
    expect(changes).toContain('"key":"a3f9c1e0d2"');
    expect(shown).toEqual([`changes: ${CHANGES}`]);
    expect(kept).toBeUndefined();
  });

  it('an update that --max-age skips writes no change file', async () => {
    const { changes } = await update({ ...UPDATE, maxAgeMinutes: 60 }, { lastAt: '2026-11-12T06:48:00.000Z', records: [newThread] });
    expect(changes).toBeUndefined();
  });
});

// A mailbox run that left one linked file behind, to be tried again.
const withProblem = (): SourceRun => ({
  ...run(1),
  notes: { skipped: [], failed: [{ path: 'Inbox/Budget.md: Budget.xlsx', reason: 'transient: timeout', messageId: 'm1' }], givenUp: [], archived: [] },
});

describe('the problem file of a run', () => {
  it('a run with a problem prints problems: <path> after changes: <path>', async () => {
    const { problems, shown } = await update(UPDATE, { records: [newThread], outcome: ok([withProblem()]) });
    expect(problems).toContain('"message_id":"m1"');
    expect(shown).toEqual([`changes: ${CHANGES}`, `problems: ${PROBLEMS}`]);
  });

  it('a run that stopped writes the problems of the sources that ran before it stopped', async () => {
    const stopped = err({ step: 'listFolders', cause: 'auth', message: 'sign in again', ran: [withProblem()] });
    const { problems, shown } = await update(UPDATE, { outcome: stopped });
    expect(problems).toContain('"list":"failed"');
    expect(shown).toEqual([`problems: ${PROBLEMS}`]);
  });

  it('a run with no problem prints no problems: line', async () => {
    const { problems, shown } = await update(UPDATE, { records: [newThread] });
    expect(problems).toBeUndefined();
    expect(shown).toEqual([`changes: ${CHANGES}`]);
  });
});

describe('what an update leaves when there is little to do', () => {
  it('an update that changed nothing shows no line of a change file', async () => {
    const { changes, shown } = await update(UPDATE);
    expect(changes).toBeUndefined();
    expect(shown).toStrictEqual([]);
  });

  it('an update with no source to sync still keeps its time', async () => {
    const { kept } = await update(UPDATE, { outcome: ok([]) });
    expect(kept).toContain(`"at": "${NOW}"`);
  });

  it('without --keep-runs, the run folders of 7 days or less stay, and the older ones go', async () => {
    const { removed } = await update(UPDATE, { folders: ['2026-11-05T07-00-00.000Z', '2026-11-05T06-59-59.999Z'] });
    expect(removed).toEqual(['kb/_runs/2026-11-05T06-59-59.999Z']);
  });

  it('a record that cannot be written is logged with its cause, and the update ends as it ran', async () => {
    const { outcome, kept, logged } = await update(UPDATE, { failRecordWrite: true });
    expect(outcome).toEqual(CLEAN);
    expect(kept).toBeUndefined();
    expect(logged).toEqual([{ level: 'warn', event: 'lastUpdate.unkept', meta: { cause: 'write-failed' } }]);
  });

  it('with a max age of 60 minutes, an update in the same minute as the last one does nothing', async () => {
    const { ran } = await update({ ...UPDATE, maxAgeMinutes: 60 }, { lastAt: NOW });
    expect(ran).toHaveLength(0);
  });

  it('with a max age of 60 minutes, an update exactly 60 minutes after the last one runs', async () => {
    const { ran } = await update({ ...UPDATE, maxAgeMinutes: 60 }, { lastAt: '2026-11-12T06:00:00.000Z' });
    expect(ran).toHaveLength(1);
  });
});
