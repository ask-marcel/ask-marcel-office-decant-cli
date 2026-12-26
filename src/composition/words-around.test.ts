import { describe, expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { updateSaying, wholeCopy } from '../test-helpers/whole-copy-world.ts';
import type { Files } from '../use-cases/ports/files.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, exitCodeOf, pruneExitCode } from './exit-code.ts';

const REPORT = 'kb/_sync-report.md';
const edited = '2026-09-11T08:00:00Z';

const refusing = (files: FilesFake, isRefused: (path: string) => boolean): Files => ({
  ...files,
  writeText: async (path, text) => (isRefused(path) ? { ok: false, error: { kind: 'write-failed', path, message: 'held open' } } : files.writeText(path, text)),
});

const inFolder = (files: FilesFake, folder: string): ReadonlyArray<string> => [...files.written.keys()].filter((path) => path.startsWith(`${folder}/`));

describe('the overall report, which comes after the last source', () => {
  it('is named, and the run ends with failures, when it could not be written', async () => {
    const files = await wholeCopy();
    const before = files.written.get(REPORT);
    const ran = await updateSaying(
      refusing(files, (path) => path === REPORT),
      { edited }
    );

    expect(exitCodeOf(ran.outcome)).toBe(EXIT_DONE_WITH_FAILURES);
    expect(ran.shown).toContain(`not written: ${REPORT} (this page stays as it was, and the next run draws it again: held open)`);
    expect(files.written.get(REPORT)).toBe(before);

    const next = await updateSaying(files, { edited }, '2026-09-12T10:00:00Z');
    expect(exitCodeOf(next.outcome)).toBe(EXIT_DONE);
    expect(next.shown).not.toContain('not written');
    expect(files.written.get(REPORT)).not.toBe(before);
  });

  it('is copied when somebody wrote in it, and the screen says so', async () => {
    const files = await wholeCopy();
    const mine = `${files.written.get(REPORT) ?? ''}\nAsk Ben.\n`;
    files.written.set(REPORT, mine);
    const { shown } = await updateSaying(files, { edited });

    expect(files.written.get('kb/_archive/2026-09-11/_sync-report.md')).toBe(mine);
    expect(shown).toContain('1 note was not as the last run had recorded it, so somebody may have written in it.');
  });
});

describe('the page of one chat', () => {
  it('that could not be written is drawn by the next run, also when nobody wrote in that chat', async () => {
    const files = await wholeCopy();
    const page = 'kb/Chats/Budget/_index.md';
    const good = files.written.get(page);
    expect(good).toContain('Budget');
    files.written.delete(page);
    const isPage = (path: string): boolean => path === page;
    const refused = await updateSaying(refusing(files, isPage), {});
    expect(exitCodeOf(refused.outcome)).toBe(EXIT_DONE_WITH_FAILURES);

    const next = await updateSaying(files, {}, '2026-09-12T10:00:00Z');
    expect(exitCodeOf(next.outcome)).toBe(EXIT_DONE);
    expect(files.written.get(page)).toBe(good);
  });
});

describe('the record of the texts of a source', () => {
  it('is saved when that source is done, so a run that is killed later loses only the last ones', async () => {
    const { writeLog } = await wholeCopy();
    const saved = writeLog.indexOf('kb/Group inboxes/Finance/.note-texts.json');

    expect(saved).toBeGreaterThan(-1);
    expect(saved).toBeLessThan(writeLog.findIndex((path) => path.startsWith('kb/Planner/')));
  });
});

describe('a plan with a new name', () => {
  const called = (name: string): string => (name === 'Move' ? 'Shift' : name);

  it('leaves nothing in the old folder, also no record of the texts, and its notes get no copy later', async () => {
    const files = await wholeCopy();
    await updateSaying(files, { called });
    await updateSaying(files, { called }, '2026-09-12T10:00:00Z');

    expect(inFolder(files, 'kb/Planner/Move')).toStrictEqual([]);
    expect(inFolder(files, 'kb/Planner/Shift')).toContain('kb/Planner/Shift/.note-texts.json');
    const record = files.written.get('kb/Planner/Shift/.note-texts.json') ?? '';
    const notes = inFolder(files, 'kb/Planner/Shift').filter((path) => path.endsWith('.md') && !path.endsWith('/_sync-report.md'));
    expect(notes.length).toBeGreaterThan(1);
    expect(notes.filter((path) => !record.includes(path.slice('kb/Planner/Shift/'.length)))).toStrictEqual([]);
  });

  it('keeps what a person wrote into its notes', async () => {
    const files = await wholeCopy();
    const notes = inFolder(files, 'kb/Planner/Move').filter((path) => path.endsWith('.md') && !path.endsWith('/_sync-report.md'));
    for (const [at, path] of notes.entries()) files.written.set(path, `${files.written.get(path) ?? ''}\nAsk Ben ${at}.\n`);
    for (const day of ['11', '12']) await updateSaying(files, { called }, `2026-09-${day}T10:00:00Z`);

    const all = [...files.written.values()].join('\n');
    expect(notes.filter((_, at) => !all.includes(`Ask Ben ${at}.`))).toStrictEqual([]);
  });
});

describe('a prune', () => {
  const pruneOver = async (files: FilesFake, disk: Files): Promise<{ readonly exit: number; readonly shown: string }> => {
    const prompt = createPromptFake([]);
    const { runPrune } = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
      files: disk,
      pruneDisk: createPruneDiskFake(files),
      runFolders: { appendText: async () => ok(undefined), removeFolder: async () => ok(undefined) },
      prompt,
      logger: createLoggerFake(),
      progress: createProgressFake(),
      clock: createClockFake('2026-12-02T10:00:00Z'),
      api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
    });
    const pruned = await runPrune({ days: 7, dryRun: false, skip: [], keepFolders: [], keepList: new Set() });
    return { exit: pruneExitCode(pruned), shown: prompt.shown.join('\n') };
  };
  const INDEX = 'kb/Mailbox/_index.md';

  it('takes a deleted note out of the record, and copies the page of a source that somebody wrote in', async () => {
    const files = await wholeCopy();
    const mine = `${files.written.get(INDEX) ?? ''}\nAsk Ben.\n`;
    files.written.set(INDEX, mine);
    expect(files.written.get('kb/Mailbox/.note-texts.json')).toContain('threads/');
    const { exit, shown } = await pruneOver(files, files);

    expect(exit).toBe(EXIT_DONE);
    expect(files.written.get('kb/Mailbox/.note-texts.json')).not.toContain('threads/');
    expect(files.written.get('kb/_archive/2026-12-02/Mailbox/_index.md')).toBe(mine);
    expect(shown).toContain('somebody may have written in it');
    expect(shown).toContain('with no copy in _archive/');
  });

  it('ends with failures and names the page that it could not write', async () => {
    const files = await wholeCopy();
    const { exit, shown } = await pruneOver(
      files,
      refusing(files, (path) => path === INDEX)
    );

    expect(exit).toBe(EXIT_DONE_WITH_FAILURES);
    expect(shown).toContain(`not written: ${INDEX} (`);
  });
});
