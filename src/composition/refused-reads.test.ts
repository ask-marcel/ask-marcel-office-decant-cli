import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf } from '../test-helpers/killed-files.ts';
import { COPIED, NEXT_DAY, chooseAll, update, wholeCopy, withFolders } from '../test-helpers/whole-copy-world.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, exitCodeOf } from './exit-code.ts';
import { parseOptions } from './options.ts';
import { preparePrune } from './prune-plan.ts';

const MADE = await wholeCopy();
await update(MADE);

// The disk itself says it with the path of the file.
const LOCKED = 'EBUSY: locked';

// A disk that refuses the reads of one file named by their number, and counts them.
const refusing = (disk: FilesFake, file: string, refused: (read: number) => boolean): { readonly files: FilesFake; readonly reads: () => number } => {
  let reads = 0;
  const readText: FilesFake['readText'] = async (path) => {
    if (path !== file) return disk.readText(path);
    reads += 1;
    return refused(reads) ? err({ kind: 'read-failed', path, message: LOCKED }) : disk.readText(path);
  };
  return { files: { ...disk, readText }, reads: () => reads };
};

const under = (disk: FilesFake, folder: string): ReadonlyArray<readonly [string, string]> => [...disk.written].filter(([path]) => path.startsWith(`${folder}/`));

describe('a record of a source that the disk refuses at one moment', () => {
  for (const { name, folder } of COPIED) {
    it(`never asks a person to choose ${name} again, and loses nothing`, async () => {
      const state = `${folder}/.sync-state.json`;
      const counted = refusing(withFolders(copyOf(MADE)), state, () => false);
      await update(counted.files);
      expect(counted.reads()).toBeGreaterThan(1);

      for (let refused = 1; refused <= counted.reads(); refused += 1) {
        const disk = withFolders(copyOf(MADE));
        const { outcome, shown } = await update(refusing(disk, state, (read) => read === refused).files);

        expect(shown).not.toMatch(/choose|no record of|interrupted/i);
        if (exitCodeOf(outcome) === EXIT_DONE_WITH_FAILURES) expect(shown).toContain(`${state} cannot be read (${LOCKED})`);
        expect(disk.written.get(state)).toBe(MADE.written.get(state) ?? '');
        expect(under(disk, folder).map(([path]) => path)).toEqual(under(MADE, folder).map(([path]) => path));
      }
    });
  }

  it('names the file beside the state as well, and does not read the source whole for it', async () => {
    const cursor = 'kb/Mailbox/.sync-cursor.json';
    const disk = withFolders(copyOf(MADE));
    const { outcome, shown } = await update(refusing(disk, cursor, () => true).files);

    expect(exitCodeOf(outcome)).toBe(EXIT_DONE_WITH_FAILURES);
    expect(shown).toContain(`${cursor} cannot be read (${LOCKED})`);
    expect(under(disk, 'kb/Mailbox')).toEqual(under(MADE, 'kb/Mailbox'));
  });
});

describe('another file of the copy that the disk refuses', () => {
  it('an agenda is named, and stays for the run that can compare it', async () => {
    const agenda = 'kb/Calendar/_agenda.jsonl';
    const disk = withFolders(copyOf(MADE));
    disk.written.set(agenda, '{"event_id":"old"}\n');
    const { outcome, shown } = await update(refusing(disk, agenda, () => true).files);

    expect(exitCodeOf(outcome)).toBe(EXIT_DONE_WITH_FAILURES);
    expect(shown).toContain('Calendar: 0 converted, 0 moved, 0 archived, 0 skipped, 1 failed.');
    expect(disk.written.get('kb/_sync-report.md')).toContain(LOCKED);
    expect(disk.written.get(agenda)).toBe('{"event_id":"old"}\n');
  });

  it('a report of a source keeps the runs that are in it', async () => {
    const report = 'kb/Calendar/_sync-report.md';
    const disk = withFolders(copyOf(MADE));
    disk.written.set(report, 'the runs before');
    const locked = refusing(disk, 'kb/Calendar/_agenda.jsonl', () => true).files;
    await update(refusing(locked, report, () => true).files);
    expect(disk.written.get(report)).toBe('the runs before');

    await update(locked);
    expect(disk.written.get(report)).toContain('the runs before');
    expect(disk.written.get(report)).toContain(LOCKED);
  });

  it('settings stop the run and are named, and keep what they hold', async () => {
    const settings = 'kb/.sync-settings.json';
    const disk = withFolders(copyOf(MADE));
    disk.written.set(settings, '{"since":"2026-01-01","timezone":"UTC","pruneAfterDays":7}\n');
    const { files } = refusing(disk, settings, () => true);
    for (const ran of [await update(files), await update(files, NEXT_DAY, { dryRun: true }), await chooseAll(files)]) {
      expect(ran.outcome).toMatchObject({ ok: false, error: { step: 'readSince', message: LOCKED } });
    }
    // Refused only when the reach is kept.
    const later = refusing(disk, settings, (read) => read > 1).files;
    await update(later, NEXT_DAY, { since: '2026-02-01' });
    expect(disk.written.get(settings)).toContain('"pruneAfterDays":7');
  });

  it('settings are not read as none for a prune', async () => {
    const options = parseOptions(['update']);
    if (!options.ok) throw new Error('no options');
    const { files } = refusing(MADE, 'kb/.sync-settings.json', () => true);
    const planned = await preparePrune(options.value, 'kb', files, '2026-09-11');
    expect(planned).toEqual(err(`ask-marcel-office-sync cannot read kb/.sync-settings.json: ${LOCKED}. Close each program that uses this file, then run again.`));
    expect((await preparePrune(options.value, 'kb', MADE, '2026-09-11')).ok).toBe(true);
  });

  it('exit is done when nothing is refused', async () => {
    expect(exitCodeOf((await update(withFolders(copyOf(MADE)))).outcome)).toBe(EXIT_DONE);
  });
});
