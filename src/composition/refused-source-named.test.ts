import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf, killedAfter } from '../test-helpers/killed-files.ts';
import { COPIED, TWINS, choose, chooseAll, update, updateSaying, wholeCopy, withFolders } from '../test-helpers/whole-copy-world.ts';
import type { Ran, Twin } from '../test-helpers/whole-copy-world.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, exitCodeOf } from './exit-code.ts';

// The record of a source, and the file beside it.
const RECORDS = ['.sync-state.json', '.sync-cursor.json'];
const LATER = '2026-09-12T10:00:00Z';

type Run = (files: FilesFake, now: string) => Promise<Ran>;

// Named on the screen, in the report and in the file for programs, with the exit code of a run that could not do it all.
const isNamed = async (made: FilesFake, path: string, run: Run): Promise<void> => {
  const disk = withFolders(copyOf(made));
  const readText: FilesFake['readText'] = async (one) => (one === path ? err({ kind: 'read-failed', path, message: 'EBUSY: locked' }) : disk.readText(one));
  const { outcome, shown } = await run({ ...disk, readText }, LATER);
  const said = `${path} cannot be read (EBUSY: locked)`;
  const rows = [...disk.written].filter(([one]) => one.endsWith('/problems.jsonl') && !made.written.has(one)).flatMap(([, text]) => text.split('\n'));

  expect(exitCodeOf(outcome)).toBe(EXIT_DONE_WITH_FAILURES);
  expect(shown).toContain(said);
  expect(disk.written.get('kb/_sync-report.md')).toContain(said);
  expect(rows.filter((row) => row.includes(said))).toHaveLength(1);
};

const MADE = await wholeCopy();
await update(MADE);

describe('a source whose record the disk refuses', () => {
  for (const { name, folder } of COPIED) {
    it(`is named by an update that takes it from the copy, and when it is chosen again: ${name}`, async () => {
      for (const file of RECORDS) {
        await isNamed(MADE, `${folder}/${file}`, update);
        await isNamed(MADE, `${folder}/${file}`, chooseAll);
      }
    });
  }
});

describe('one of two sources of one name whose record the disk refuses', () => {
  const both = async ({ first, second }: Twin): Promise<FilesFake> => {
    const made = withFolders(createFilesFake());
    await choose(made, first);
    await choose(made, second);
    await update(made);
    return made;
  };

  for (const twin of TWINS) {
    it(`is named, and the other one does not stand for it: ${twin.kind}`, async () => {
      const made = await both(twin);
      const records = [...made.written.keys()].filter((path) => path.endsWith('/.sync-state.json'));
      expect(records).toHaveLength(2);
      for (const record of records) {
        for (const file of RECORDS) await isNamed(made, record.replace('.sync-state.json', file), update);
      }
    });

    it(`is named while the other one still waits for its first copy: ${twin.kind}`, async () => {
      const made = withFolders(createFilesFake());
      await choose(made, twin.first);
      await choose(killedAfter(made, 1).files, twin.second).catch(() => undefined);
      expect(made.written.get('kb/.chosen-sources.json')).toContain(`"kind": "${twin.kind}"`);
      expect([...made.written.keys()].filter((path) => path.endsWith('/.sync-state.json'))).toEqual([`${twin.folder}/.sync-state.json`]);
      for (const file of RECORDS) await isNamed(made, `${twin.folder}/${file}`, update);
    });
  }

  // The disk writes over no file that it refused in this run, but for a record that the run has read before.
  for (const twin of TWINS) {
    it(`at one look only is named, or saved as if nothing had been refused, when the source has changed: ${twin.kind}`, async () => {
      const made = await both(twin);
      const changed = { edited: '2026-09-11T18:00:00Z' };
      // The disk refuses one read of a record, by its number, or none.
      const refusing = async (record: string, refused: number): Promise<Ran & { readonly disk: FilesFake; readonly reads: number }> => {
        const disk = withFolders(copyOf(made));
        let reads = 0;
        const readText: FilesFake['readText'] = async (path) => {
          if (path === record) reads += 1;
          return path === record && reads === refused ? err({ kind: 'read-failed', path, message: 'EBUSY: locked' }) : disk.readText(path);
        };
        const ran = await updateSaying({ ...disk, readText }, changed, LATER);
        return { ...ran, disk, reads };
      };
      const records = [...made.written.keys()].filter((path) => RECORDS.some((file) => path.endsWith(`/${file}`)));
      const recordsOn = (disk: FilesFake): ReadonlyArray<string | undefined> => records.map((path) => disk.written.get(path));
      const good = recordsOn((await refusing('', 0)).disk);
      expect(good.filter((text, at) => text !== recordsOn(made)[at]).length).toBeGreaterThan(1);

      for (const record of records) {
        const { reads } = await refusing(record, 0);
        expect(reads).toBeGreaterThan(2);
        for (let refused = 1; refused <= reads; refused += 1) {
          const { disk, outcome, shown } = await refusing(record, refused);
          const isSaid = exitCodeOf(outcome) === EXIT_DONE_WITH_FAILURES && shown.includes(`${record} cannot be read (EBUSY: locked)`);
          if (!isSaid) expect([exitCodeOf(outcome), recordsOn(disk)]).toEqual([EXIT_DONE, good]);

          expect(exitCodeOf((await updateSaying(disk, changed, LATER)).outcome)).toBe(EXIT_DONE);
          expect(recordsOn(disk)).toEqual(good);
        }
      }
    });
  }
});
