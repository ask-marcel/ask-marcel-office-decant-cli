import { describe, expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { changeState } from '../test-helpers/change-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf } from '../test-helpers/killed-files.ts';
import { FOLDERS, MEETING, SOURCES, WHOLE, copiesOf, holding, run, worldOf } from '../test-helpers/repair-world.ts';
import type { World } from '../test-helpers/repair-world.ts';
import type { NotebookPage, NotebookSection } from '../domain/onenote.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { createSlowClock } from '../test-helpers/slow-clock.ts';
import { lostOf, writeIn } from '../test-helpers/story-faults.ts';
import type { Files, FilesError } from '../use-cases/ports/files.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';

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

const PART = (name: string, type: string, body: string): string =>
  `--B\r\nContent-Type: ${type}; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\n\r\n${body}\r\n`;
const CARRIER = `Subject: Talk\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n--B\r\nContent-Type: text/plain\r\n\r\nYes.\r\n${PART('Notes.txt', 'text/plain', 'Hello')}${PART('Seats.csv', 'text/csv', 'a,b\r\n1,2')}--B--\r\n`;

// Version 0.3.0 made no notes of the files inside this saved mail. A repair makes them, and then the disk refuses the record.
describe('the notes that a run made for the first time, and that its record does not name', () => {
  for (const source of SOURCES.filter(({ note }) => note === 'Seats.csv')) {
    it.each(['10', '11'])(`keep what somebody wrote into them, and stay as they are while the disk takes no copy, on day %s: ${source.name}`, async (next) => {
      const turn = async (files: FilesFake, day: string, more: Partial<RunSyncInput> = {}): Promise<string> =>
        run(files, more, { ...worldOf(WHOLE), now: `2026-09-${day}T10:00:00Z`, mail: { attachmentRaw: { a4: CARRIER } } });
      const files = createFilesFake(FOLDERS);
      await turn(files, '08', { ...source.ask, command: 'sync' });
      const isInside = (path: string): boolean => /\/Saved\/(?:Notes\.txt|Seats\.csv)\.md$/.test(path);
      const inside = [...files.written.keys()].filter(isInside);
      for (const path of inside) files.written.delete(path);
      const card = [...files.written.keys()].find((path) => path.endsWith('/_attachments/Seats.csv.md')) ?? '';
      files.written.set(card, recordOf(files, card).replace('> Shall we meet?', '[Quoted reply chain removed — pass --keep-quoted true to include it]'));
      await changeState(files, source.state, (state) =>
        JSON.stringify(
          JSON.parse(without(state, ['cutAsked', 'carriedMended']), (_, value: unknown) =>
            Array.isArray(value) ? value.filter((one: unknown) => typeof one !== 'string' || !isInside(one)) : value
          )
        )
      );
      // A mailbox saves its record one more time before the first note.
      await turn(fullAfter(files, source.ask.mailbox === true ? 2 : 1).disk, '10');
      expect(inside.filter((path) => files.written.has(path))).toEqual(inside);
      expect(inside).toHaveLength(2);

      const words = writeIn(files, 'Ask Ben');
      const written = inside.map((path) => recordOf(files, path));
      const isFull = (path: string): boolean => path.includes('/_archive/') && isInside(path);
      await turn({ ...files, writeText: async (path, text) => (isFull(path) ? FULL : files.writeText(path, text)) }, next);
      expect(inside.map((path) => recordOf(files, path))).toEqual(written);
      expect(files.written.get('kb/_sync-report.md')).toContain('the disk is full');

      await turn(files, next);
      expect(lostOf(files, words)).toStrictEqual([]);
    });
  }
});

const WORK = [{ id: 'nb', name: 'Work', webUrl: '', site: undefined }];
const DAY = '2026-09-08T10:00:00Z';
const pageIn = (id: string, title: string): NotebookPage => ({ id, title, created: DAY, lastModified: DAY, webUrl: '' });
const IDEAS = pageIn('p1', 'Ideas');
const TOP = { id: 's2', name: 'Notes', group: '' };
const IN_GROUP = { id: 's1', name: 'Notes', group: 'Team' };
const work = (sections: ReadonlyArray<NotebookSection>, pages: Readonly<Record<string, ReadonlyArray<NotebookPage>>>): Partial<World> => ({
  notebook: createNotebookReaderFake({ notebooks: WORK, sections: { nb: sections }, pages }),
});

describe('a new note that a refused run made, and that is easy to take for another one', () => {
  it.each([
    [
      'a page beside one with the same end of its path',
      { notebookId: 'nb' },
      'kb/OneNote/Work/Notes/Ideas.md',
      work([IN_GROUP], { s1: [IDEAS] }),
      work([IN_GROUP, TOP], { s1: [IDEAS], s2: [pageIn('p2', 'Ideas')] }),
    ],
    [
      'a page with the title of a page that the tool draws',
      { notebookId: 'nb' },
      'kb/OneNote/Work/Notes/_index.md',
      work([TOP], { s2: [IDEAS] }),
      work([TOP], { s2: [IDEAS, pageIn('p2', '_index')] }),
    ],
    [
      'a meeting with the title Agenda',
      { calendar: true },
      'kb/Calendar/2026-09-12/Agenda.md',
      { calendar: { changes: [], events: {} } },
      { calendar: { changes: [{ id: 'e1', removed: false }], events: { e1: { ...MEETING, subject: 'Agenda', start: '2026-09-12T10:00:00Z', end: '2026-09-12T11:00:00Z' } } } },
    ],
  ])('keeps what somebody wrote into it: %s', async (_, ask: Partial<RunSyncInput>, note, first: Partial<World>, second: Partial<World>) => {
    const files = createFilesFake(FOLDERS);
    const turn = async (disk: FilesFake, day: string, more: Partial<World>): Promise<string> =>
      run(disk, { ...ask, command: 'sync' }, { ...worldOf(WHOLE), now: `2026-09-${day}T10:00:00Z`, ...more });
    await turn(files, '08', first);
    await turn(fullAfter(files, 0).disk, '09', second);
    const own = `${recordOf(files, note)}\nAsk Ben\n`;
    expect(own).toStartWith('---');
    files.written.set(note, own);
    await turn(files, '09', second);

    expect(copiesOf(files)).toEqual([own]);
  });
});
