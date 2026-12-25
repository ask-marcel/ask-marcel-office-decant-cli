import { describe, expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { changeState } from '../test-helpers/change-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf } from '../test-helpers/killed-files.ts';
import { FOLDERS, SOURCES, WHOLE, copiesOf, holding, run, worldOf } from '../test-helpers/repair-world.ts';
import { createSlowClock } from '../test-helpers/slow-clock.ts';
import { lostOf, writeIn } from '../test-helpers/story-faults.ts';
import type { Files, FilesError } from '../use-cases/ports/files.ts';

// The disk of a slow computer: each save of a record is slow, so the saves after it wait. A repair must not write a note
// again on the word of a save that waits.
const FULL: Result<never, FilesError> = { ok: false, error: { kind: 'write-failed', path: '', message: 'the disk is full' } };

const isRecord = (path: string): boolean => path.endsWith('/.sync-state.json');

// Takes so many saves of a record, and refuses each one after them.
const fullAfter = (files: FilesFake, most: number): { readonly disk: FilesFake; readonly saves: () => number } => {
  let saves = 0;
  const writeText: Files['writeText'] = async (path, text) => {
    if (isRecord(path)) saves += 1;
    return isRecord(path) && saves > most ? FULL : files.writeText(path, text);
  };
  return { disk: { ...files, writeText }, saves: () => saves };
};

const onDay = async (files: FilesFake, day: string, text = WHOLE): Promise<string> =>
  run(files, {}, { ...worldOf(text), now: `2026-09-${day}T10:00:00Z`, saveClock: createSlowClock() });

const recordOf = (files: FilesFake, path: string): string => files.written.get(path) ?? '';

describe('a repair on a slow disk that refuses a save of the record', () => {
  for (const source of SOURCES) {
    it(`writes no note while the start of the repair is not saved, and does it on the first good day: ${source.name}`, async () => {
      const { files, path, held } = await holding(source, (note) => `${note}\nAsk Ben\n`);
      for (const day of ['10', '11']) {
        await onDay(fullAfter(files, 0).disk, day);
        expect([day, files.written.get(path)]).toEqual([day, held]);
        expect(files.written.get('kb/_sync-report.md')).toContain('the disk is full');
      }
      await onDay(files, '12');

      expect(files.written.get(path)).toEndWith('Yes.\n\n> Shall we meet?\n\nAsk Ben\n');
      expect(copiesOf(files).filter((text) => text === held)).toHaveLength(1);
    });

    it(`keeps each word, and writes a note again only when the record on the disk asks for it: ${source.name}`, async () => {
      const { files: start, path, held } = await holding(source, (note) => `${note} `);
      const words = writeIn(start, 'Ask Ann');
      const before = recordOf(start, path);
      const probe = fullAfter(copyOf(start, FOLDERS), Infinity);
      await onDay(probe.disk, '10');
      const wrong: string[] = [];
      for (let most = 0; most <= probe.saves(); most += 1) {
        const files = copyOf(start, FOLDERS);
        await onDay(fullAfter(files, most).disk, '10');
        if (recordOf(files, source.state) === recordOf(start, source.state) && recordOf(files, path) !== before) wrong.push(`${most} saves: written early`);
        const later = writeIn(files, 'Ask Ben');
        for (const day of ['11', '12']) await onDay(files, day);
        wrong.push(...lostOf(files, [...words, ...later]).map((word) => `${most} saves: ${word}`));
      }

      expect(held).not.toBe('');
      expect(probe.saves()).toBeGreaterThan(0);
      expect(wrong).toStrictEqual([]);
    });
  }
});

const LINE = '\nAsk Ben\n';
const without = (state: string, names: ReadonlyArray<string>): string => JSON.stringify(JSON.parse(state, (key, value: unknown) => (names.includes(key) ? undefined : value)));

// The first save of the record in the run lands and is slow, and the disk refuses the ones after it.
describe('a second save of a record at the start of a run, refused after a slow one that landed', () => {
  it('starts no repair of the chats after their time zone was written down', async () => {
    const chats = SOURCES.find(({ ask }) => ask.chats === true);
    if (chats === undefined) throw new Error('no chats');
    const { files, path, held } = await holding(chats, (note) => `${note}${LINE}`);
    files.written.set('kb/.sync-settings.json', '{ "since": "all", "timezone": "Europe/Berlin" }');
    await changeState(files, chats.state, (state) => without(state, ['zone']));
    await onDay(fullAfter(files, 1).disk, '10');

    expect(recordOf(files, chats.state)).toContain('Europe/Berlin');
    expect(recordOf(files, chats.state)).not.toContain('cutAsked');
    expect(recordOf(files, path)).toBe(held);
  });

  it.each(SOURCES.filter(({ note }) => note === 'Seats.csv').map((source) => [source.name, source] as const))(
    'asks for no thread that lost a file, whose cards the next good run writes: %s',
    async (_, source) => {
      const files = createFilesFake(FOLDERS);
      await run(files, { ...source.ask, command: 'sync' }, worldOf(WHOLE));
      await changeState(files, source.state, (state) => without(state, ['carriedMended', 'picturesBrought']));
      writeIn(files, 'Ask Ben');
      const { threads } = JSON.parse(recordOf(files, source.state)) as { readonly threads: Readonly<Record<string, { readonly file: string }>> };
      const row = { list: 'given-up', place: Object.values(threads)[0]?.file, item: 'Plan.pdf', message: 'transient: busy' };
      files.written.set('kb/_runs/2026-09-01/problems.jsonl', `${JSON.stringify(row)}\n`);
      const disk: FilesFake = { ...files, listDirectoryNames: async (folder) => (folder === 'kb/_runs' ? ok(['2026-09-01']) : files.listDirectoryNames(folder)) };
      const cards = [...files.written].filter(([path]) => path.endsWith('.md') && !path.includes('/_sync-report'));
      const written = (): ReadonlyArray<string> => cards.flatMap(([path, text]) => (files.written.get(path) === text ? [] : [path]));

      await onDay(fullAfter(disk, 1).disk, '10', 'Yes.\n\nAt nine.');
      expect(recordOf(files, source.state)).toContain('"carriedMended"');
      expect(recordOf(files, source.state)).not.toContain('"again"');
      expect([written(), copiesOf(files)]).toStrictEqual([[], []]);

      await onDay(disk, '11', 'Yes.\n\nAt nine.');
      expect(written().map((path) => path.split('/').at(-1))).toContain('Old talk.md');
      expect(
        lostOf(
          files,
          cards.flatMap(([, text]) => text.match(/Ask Ben \d+\./g) ?? [])
        )
      ).toStrictEqual([]);
    }
  );
});
