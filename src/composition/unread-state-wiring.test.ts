import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf, killedAfter } from '../test-helpers/killed-files.ts';
import { COPIED, chooseAll, update, wholeCopy, withFolders } from '../test-helpers/whole-copy-world.ts';
import type { KindOfCopy, Ran } from '../test-helpers/whole-copy-world.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, exitCodeOf } from './exit-code.ts';

// The first update after a first copy adds its marks to the states.
const MADE = await wholeCopy();
await update(MADE);

const stateOf = ({ folder }: KindOfCopy): string => `${folder}/.sync-state.json`;

const under = (disk: FilesFake, folder: string): ReadonlyArray<readonly [string, string]> =>
  [...disk.written].filter(([path]) => path.startsWith(`${folder}/`)).toSorted(([one], [other]) => one.localeCompare(other));

const pathsUnder = (disk: FilesFake, folder: string): ReadonlyArray<string> => under(disk, folder).map(([path]) => path);

const noteOf = (disk: FilesFake, { folder, note }: KindOfCopy): string =>
  under(disk, folder).find(([path]) => path.toLowerCase().endsWith(`/${note.toLowerCase()}.md`))?.[0] ?? `no note ${note}`;

// All that hold what came from the source, and no page that the tool draws from them.
const notesOf = (disk: FilesFake, { folder }: KindOfCopy): ReadonlyArray<string> =>
  pathsUnder(disk, folder).filter((path) => path.endsWith('.md') && !/\/_(?:index|members|board|org-chart|sync-report)\.md$/.test(path));

// The words of a person, at the end of the last line of each note.
const WORDS = 'Ask Ben first.';

const damaged = (source: KindOfCopy, change: (state: string) => string): FilesFake => {
  const disk = withFolders(copyOf(MADE));
  const state = stateOf(source);
  disk.written.set(state, change(disk.written.get(state) ?? ''));
  for (const note of notesOf(disk, source)) disk.written.set(note, `${(disk.written.get(note) ?? '').trimEnd()} ${WORDS}\n`);
  return disk;
};

const cut = (state: string): string => state.slice(0, Math.floor(state.length * 0.9));
const empty = (): string => '';

// The file beside it says the same names. Without it, nothing but the notes does.
const withoutCursor = (disk: FilesFake, { folder }: KindOfCopy): FilesFake => {
  disk.written.delete(`${folder}/.sync-cursor.json`);
  return disk;
};

const archived = (disk: FilesFake, path: string): ReadonlyArray<string> => {
  const end = path.slice('kb/'.length);
  const isCopy = ([one]: readonly [string, unknown]): boolean => one.startsWith('kb/_archive/') && one.endsWith(`/${end}`);
  return [...[...disk.written].filter(isCopy).map(([, text]) => text), ...[...disk.binary].filter(isCopy).map(([, bytes]) => new TextDecoder().decode(bytes))];
};

const exitOf = ({ outcome }: Ran): number => exitCodeOf(outcome);

const withoutDays = (state: string | undefined): unknown => JSON.parse(state ?? '{}', (key, value: unknown) => (/^(?:asked|syncedAt)$/.test(key) ? undefined : value));

const readWhole = (disk: FilesFake, source: KindOfCopy): void => {
  expect(withoutDays(disk.written.get(stateOf(source)))).toEqual(withoutDays(MADE.written.get(stateOf(source))));
  expect(pathsUnder(disk, source.folder)).toEqual(pathsUnder(MADE, source.folder));
  const lost = notesOf(disk, source).filter((note) => ![disk.written.get(note) ?? '', ...archived(disk, note)].some((text) => text.includes(WORDS)));
  expect(lost).toStrictEqual([]);
};

const LOST_WITHOUT_TEXT = new Set(['the chats', 'a site', 'a group inbox', 'a To Do list', 'a team', 'a notebook', 'the lists of a site', 'a plan']);

describe('an update with a state that the disk refuses', () => {
  for (const source of COPIED) {
    it(`names ${source.name}, changes nothing of it, and the next one goes on`, async () => {
      const disk = withFolders(copyOf(MADE));
      const locked: FilesFake = {
        ...disk,
        readText: async (path) => (path === stateOf(source) ? err({ kind: 'read-failed', path, message: 'EBUSY: locked' }) : disk.readText(path)),
      };
      const stopped = await update(locked);

      expect(exitOf(stopped)).toBe(EXIT_DONE_WITH_FAILURES);
      expect(stopped.shown).toContain(`${stateOf(source)} cannot be read (EBUSY: locked)`);
      expect(disk.written.get('kb/_sync-report.md')).toContain('cannot be read (EBUSY: locked)');
      expect(under(disk, source.folder)).toEqual(under(MADE, source.folder));

      const next = await update(disk);
      expect([exitOf(next), next.shown.includes('cannot be read')]).toEqual([EXIT_DONE, false]);
    });
  }
});

describe('an update with a refused state', () => {
  const refusing = async (folder: string, more: Parameters<typeof update>[2]): Promise<Ran> => {
    const disk = withFolders(copyOf(MADE));
    const readText: FilesFake['readText'] = async (path) =>
      path === `${folder}/.sync-state.json` ? err({ kind: 'read-failed', path, message: 'EBUSY: locked' }) : disk.readText(path);
    return update({ ...disk, readText }, undefined, more);
  };

  it('says nothing of a source that this update does not take', async () => {
    const ran = await refusing('kb/People', { people: false });
    expect([exitOf(ran), ran.shown.includes('EBUSY')]).toEqual([EXIT_DONE, false]);
  });

  it('names each To Do list of a name one time when Microsoft lists them too', async () => {
    const ran = await refusing('kb/To Do/Tasks', { every: ['todo'] });
    expect([exitOf(ran), ran.shown.split('EBUSY').length - 1]).toEqual([EXIT_DONE_WITH_FAILURES, 2]);
  });
});

describe('an update with a damaged state', () => {
  const again = async (source: KindOfCopy, change: (state: string) => string): Promise<void> => {
    const disk = damaged(source, change);
    const broken = disk.written.get(stateOf(source)) ?? '';
    const ran = await update(disk);

    expect(exitOf(ran)).toBe(EXIT_DONE);
    expect(ran.shown).toContain(`The record of what was copied from ${source.label} was damaged. It is kept in _archive/2026-09-11/${stateOf(source).slice('kb/'.length)}`);
    expect(disk.written.get('kb/_sync-report.md')).toContain(`from ${source.label} was damaged`);
    expect(archived(disk, stateOf(source))).toEqual([broken]);
    expect(ran.shown).toMatch(/(?:1 note|\d notes) in which somebody had written (?:was|were) written again\. A copy of (?:it|each), as it was, is in _archive\/2026-09-11\/\./);
    expect(JSON.parse(disk.written.get('kb/.reread-sources.json') ?? '')).toStrictEqual([]);
    readWhole(disk, source);

    const next = await update(disk, '2026-09-12T10:00:00Z');
    expect([exitOf(next), next.shown.includes('damaged')]).toEqual([EXIT_DONE, false]);
    readWhole(disk, source);
  };

  for (const source of COPIED) {
    it(`that was cut off reads ${source.name} whole, keeps the damaged file and the words of a person, and says so one time`, async () => {
      await again(source, cut);
    });

    // The run is killed after each of its writes, the ones that put the state aside first.
    it(`loses nothing of ${source.name} when that run is killed`, async () => {
      for (let most = 1; ; most += 1) {
        const disk = damaged(source, cut);
        const killed = killedAfter(disk, most);
        const isKilled = await update(killed.files).then(
          () => killed.writes() < most,
          () => true
        );
        const last = await update(disk, '2026-09-12T10:00:00Z');

        expect(exitOf(last)).toBe(EXIT_DONE);
        expect(archived(disk, stateOf(source))).toContain(cut(MADE.written.get(stateOf(source)) ?? ''));
        readWhole(disk, source);
        if (isKilled && killed.writes() < most) break;
      }
    }, 60_000);

    it(`that is empty reads ${source.name} whole`, async () => {
      await again(source, empty);
    });

    if (LOST_WITHOUT_TEXT.has(source.name))
      it(`that is empty, with nothing beside it, names ${source.name} in each run until it is chosen again`, async () => {
        const disk = withoutCursor(damaged(source, empty), source);
        const first = await update(disk);
        const second = await update(disk);

        expect([first, second].map(exitOf)).toEqual([EXIT_DONE_WITH_FAILURES, EXIT_DONE_WITH_FAILURES]);
        expect(second.shown).toContain(`${stateOf(source)} is damaged and does not say any more what it is the record of.`);
        expect(noteOf(disk, source)).not.toContain('no note');

        await chooseAll(disk);
        expect(exitOf(await update(disk))).toBe(EXIT_DONE);
        readWhole(disk, source);
      });
  }

  it('reads again the libraries that were chosen, and no other one of the site', async () => {
    const [site] = COPIED.filter(({ name }) => name === 'a site');
    if (site === undefined) throw new Error('no site');
    const disk = damaged(site, cut);
    await update(disk);

    expect(await withFolders(disk).listDirectoryNames(site.folder)).toEqual({ ok: true, value: ['Documents', 'Specs'] });
    expect(JSON.parse(disk.written.get('kb/.chosen-sources.json') ?? '{}').sources).toStrictEqual([]);
  });

  it('puts nothing aside in a dry run, and names the source', async () => {
    const [mailbox] = COPIED;
    if (mailbox === undefined) throw new Error('no mailbox');
    const disk = damaged(mailbox, cut);
    const before = new Map(disk.written);
    const ran = await update(disk, undefined, { dryRun: true });

    expect(ran.shown).toContain('A run that is no dry run keeps a copy of it');
    expect([disk.written, disk.binary.size]).toEqual([before, MADE.binary.size]);
  });
});
