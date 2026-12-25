import { describe, expect, it } from 'bun:test';
import { compareText } from '../domain/utilities/compare-text.ts';
import { err, ok } from '../domain/result.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createOwnerOf } from '../use-cases/folder-owner.ts';
import { createListSyncedSources } from '../use-cases/list-synced-sources.ts';
import { groupPrunes } from '../use-cases/prune-group.ts';
import { linkHolders } from '../use-cases/prune-links.ts';
import { notebookPrunes } from '../use-cases/prune-notebook.ts';
import { planPrunes, todoPrunes } from '../use-cases/prune-tasks.ts';
import type { TaskPruneDeps } from '../use-cases/prune-tasks.ts';
import { teamPrunes } from '../use-cases/prune-team.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { copyOf } from '../test-helpers/killed-files.ts';
import { onceForEachDisk } from '../test-helpers/once-for-each-disk.ts';
import { NEXT_DAY, TWINS, choose, chooseAll, libraryId, update, updateSaying, wholeCopy, withFolders } from '../test-helpers/whole-copy-world.ts';
import type { Ran, Said } from '../test-helpers/whole-copy-world.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, exitCodeOf } from './exit-code.ts';

const MADE = await wholeCopy();
await update(MADE);

const EDITED = '2026-09-11T08:00:00Z';

const exitOf = ({ outcome }: Ran): number => exitCodeOf(outcome);

const under = (disk: FilesFake, folder: string): Readonly<Record<string, string>> =>
  Object.fromEntries([...disk.written].filter(([path]) => path.startsWith(`${folder}/`)).toSorted(([one], [other]) => compareText(one, other)));

const notesUnder = (disk: FilesFake, folder: string): ReadonlyArray<string> => Object.keys(under(disk, folder)).filter((path) => path.endsWith('.md'));

const besideOf = (disk: FilesFake, folder: string): string => {
  const [found] = [...disk.written.keys()].filter((path) => path.toLowerCase().startsWith(`${folder}-`.toLowerCase()) && path.endsWith('/.sync-state.json'));
  return found?.slice(0, -'/.sync-state.json'.length) ?? 'no second folder';
};

// What is left of the record of the first source: nothing at all, or a piece from before its name.
const LEFT: ReadonlyArray<readonly [string, string]> = [
  ['empty', ''],
  ['cut before its name', '{\n  "version": 1,\n  "sour'],
];

const lost = (disk: FilesFake, folder: string, left: string, hasCursor = false): void => {
  disk.written.set(`${folder}/.sync-state.json`, left);
  if (!hasCursor) disk.written.delete(`${folder}/.sync-cursor.json`);
};

const withoutFrontMatter = (disk: FilesFake, folder: string): void => {
  for (const path of notesUnder(disk, folder)) disk.written.set(path, 'words of a person');
};

// Each folder of the kind whose name begins as the one of the first source, in any case.
const foldersBeside = (disk: FilesFake, folder: string): ReadonlyArray<string> => [
  ...new Set([...disk.written.keys()].filter((path) => path.toLowerCase().startsWith(folder.toLowerCase())).map((path) => path.split('/').slice(0, 3).join('/'))),
];

const CHANGES: ReadonlyArray<readonly [string, Partial<Said>]> = [
  ['Microsoft lists them in the other order', { listed: (both) => both.toReversed() }],
  ['the first one is deleted', { listed: (both) => both.slice(1) }],
  ['the first one gets another name', { called: (name, which) => (which === 'first' ? `Old ${name}` : name) }],
  ['both get another name', { called: (name, which) => `${which} ${name}` }],
  ['the second one gets another name', { called: (name, which) => (which === 'second' ? `New ${name}` : name) }],
];

// The kinds that said nothing of a second folder before keep it so.
const OLD_KINDS = new Set(['site', 'notebook']);

for (const { kind, folder, first, second } of TWINS) {
  const hasLine = !OLD_KINDS.has(kind);

  const withBoth = onceForEachDisk(async (disk) => {
    await choose(disk, second);
    await update(disk);
    return disk;
  });
  const both = async (): Promise<FilesFake> => withFolders(copyOf(await withBoth(withFolders(copyOf(MADE)))));

  describe(`two of the kind ${kind} with one name`, () => {
    it('are two folders, in each later run', async () => {
      const disk = withFolders(copyOf(MADE));
      const before = notesUnder(disk, folder);
      const chosen = await choose(disk, second);
      const own = besideOf(disk, folder);
      expect([exitOf(chosen), notesUnder(disk, folder), notesUnder(disk, own).length > 0]).toEqual([EXIT_DONE, before, true]);
      expect(chosen.shown.split(`has a folder of its own: ${own.slice('kb/'.length)}.`).length - 1).toBe(hasLine ? 1 : 0);

      const next = await updateSaying(disk, { edited: EDITED });
      expect([exitOf(next), notesUnder(disk, folder), next.shown.includes('a folder of its own')]).toEqual([EXIT_DONE, before, false]);
      expect(Object.values(under(disk, own)).join('\n')).toContain(EDITED);
      expect(foldersBeside(disk, folder)).toHaveLength(2);
    });

    it('say nothing of a second folder when there is one source only', async () => {
      const disk = withFolders(createFilesFake());
      expect((await choose(disk, first)).shown).not.toContain('a folder of its own');
      expect(foldersBeside(disk, folder)).toEqual([folder]);
    });

    for (const [how, said] of CHANGES) {
      it(`stay in their folders when ${how}`, async () => {
        const disk = await both();
        const own = besideOf(disk, folder);
        const [ofFirst, ofSecond] = [notesUnder(disk, folder), notesUnder(disk, own)];
        // Only a plan goes to the folder of its new name.
        const [parent, name] = [folder.slice(0, folder.lastIndexOf('/')), folder.slice(folder.lastIndexOf('/') + 1)];
        const at = (path: string, which: 'first' | 'second'): string => {
          const called = said.called?.(name, which) ?? name;
          const from = which === 'first' ? folder : own;
          return kind === 'plan' && called !== name ? path.replace(from, `${parent}/${called}`) : path;
        };
        await updateSaying(disk, { ...said, edited: EDITED });
        const chosen = [await choose(disk, first, NEXT_DAY, said), await choose(disk, second, NEXT_DAY, said)];
        // One that is deleted cannot be chosen.
        expect(chosen.map((ran) => exitOf(ran)).slice(said.listed?.([1, 2]).length === 1 ? 1 : 0)).not.toContain(EXIT_DONE_WITH_FAILURES);
        const { shown } = await updateSaying(disk, { ...said, edited: EDITED });

        expect(shown).not.toMatch(/Nothing was written there|damaged/);
        expect(ofFirst.filter((path) => !disk.written.has(at(path, 'first')))).toStrictEqual([]);
        expect(ofSecond.filter((path) => !disk.written.has(at(path, 'second')))).toStrictEqual([]);
      });
    }

    it('never share a folder when the disk refuses one read of a record', async () => {
      const [parent, start] = [folder.slice(0, folder.lastIndexOf('/')), copyOf(MADE)];
      const isRecord = (path: string): boolean => path.startsWith(`${parent}/`) && path.endsWith('.sync-state.json');
      const goesOn = onceForEachDisk(async (disk) => {
        expect(exitOf(await choose(disk, second))).toBe(EXIT_DONE);
        expect(exitOf(await update(disk))).toBe(EXIT_DONE);
        expect([notesUnder(disk, folder), foldersBeside(disk, folder).length]).toEqual([notesUnder(MADE, folder), 2]);
      });
      for (const made of [start, await both()]) {
        let reads = Infinity;
        for (let refused = 1; refused <= reads; refused += 1) {
          const disk = withFolders(copyOf(made));
          let read = 0;
          const readText: FilesFake['readText'] = async (path) => {
            if (!isRecord(path)) return disk.readText(path);
            read += 1;
            return read === refused ? err({ kind: 'read-failed', path, message: 'EBUSY' }) : disk.readText(path);
          };
          const before = under(disk, folder);
          await choose({ ...disk, readText }, second);
          reads = read;
          expect(under(disk, folder)).toEqual(before);

          await goesOn(disk);
        }
        expect(reads).toBeGreaterThan(1);
      }
    }, 60_000);

    it('never share a folder when the disk refuses two looks of an update in a row', async () => {
      const made = await both();
      const parent = folder.slice(0, folder.lastIndexOf('/'));
      const own = besideOf(made, folder);
      let reads = Infinity;
      for (let refused = 1; refused < reads; refused += 1) {
        const disk = withFolders(copyOf(made));
        let read = 0;
        const readText: FilesFake['readText'] = async (path) => {
          if (!path.startsWith(`${parent}/`) || !path.endsWith('.sync-state.json')) return disk.readText(path);
          read += 1;
          return [refused, refused + 1].includes(read) ? err({ kind: 'read-failed', path, message: 'EBUSY' }) : disk.readText(path);
        };
        await update({ ...disk, readText });
        reads = read;
        expect(foldersBeside(disk, folder)).toHaveLength(2);
        expect([notesUnder(disk, folder), notesUnder(disk, own)]).toEqual([notesUnder(made, folder), notesUnder(made, own)]);
      }
      expect(reads).toBeGreaterThan(2);
    }, 60_000);

    it('are two folders also when their names differ in capitals only', async () => {
      const disk = withFolders(copyOf(MADE));
      const said: Partial<Said> = { called: (name, which) => (which === 'second' ? name.toUpperCase() : name) };
      const before = notesUnder(disk, folder);
      expect(exitOf(await choose(disk, second, NEXT_DAY, said))).toBe(EXIT_DONE);
      expect(foldersBeside(disk, folder)).toHaveLength(2);
      expect([besideOf(disk, folder).startsWith(folder.slice(0, folder.lastIndexOf('/'))), notesUnder(disk, folder)]).toEqual([true, before]);
      expect(exitOf(await updateSaying(disk, said))).toBe(EXIT_DONE);
      expect(foldersBeside(disk, folder)).toHaveLength(2);
    });

    for (const [how, left] of LEFT) {
      it(`goes on with the second one when the record of the first is ${how}, and names the first`, async () => {
        const disk = await both();
        const own = besideOf(disk, folder);
        lost(disk, folder, left);
        const before = under(disk, folder);
        const ran = await updateSaying(disk, { edited: EDITED });

        expect(exitOf(ran)).toBe(EXIT_DONE_WITH_FAILURES);
        expect(ran.shown).toContain(`${folder}/.sync-state.json is damaged and does not say any more what it is the record of.`);
        expect(ran.shown).not.toContain('was interrupted');
        expect(Object.values(under(disk, own)).join('\n')).toContain(EDITED);
        expect(under(disk, folder)).toEqual({ ...before, [`${folder}/.sync-state.json`]: '' });
        // Where the damaged one is, as long as it is not repaired.
        const next = await update(disk);
        expect(next.shown.includes(`The damaged one is kept in kb/_archive/2026-09-11/${folder.slice('kb/'.length)}/.sync-state.json.`)).toBe(left !== '');
      });
    }

    it('reads the first one again by what is kept beside its record', async () => {
      const disk = await both();
      const [own, before] = [besideOf(disk, folder), notesUnder(disk, folder)];
      lost(disk, folder, '', true);
      expect(exitOf(await update(disk))).toBe(EXIT_DONE);
      expect([notesUnder(disk, folder), besideOf(disk, folder)]).toEqual([before, own]);
    });

    it('gives each its own folder when they are chosen again', async () => {
      const disk = await both();
      const own = besideOf(disk, folder);
      const [ofFirst, ofSecond] = [notesUnder(disk, folder), notesUnder(disk, own)];
      lost(disk, folder, '');
      expect(exitOf(await choose(disk, second))).toBe(EXIT_DONE);
      expect([notesUnder(disk, folder), notesUnder(disk, own)]).toEqual([ofFirst, ofSecond]);

      expect(exitOf(await choose(disk, first))).toBe(EXIT_DONE);
      expect([notesUnder(disk, folder), notesUnder(disk, own)]).toEqual([ofFirst, ofSecond]);
      expect(exitOf(await update(disk))).toBe(EXIT_DONE);
    });

    it('gives the second one a folder of its own also when it is chosen after the record of the first is lost', async () => {
      const disk = withFolders(copyOf(MADE));
      lost(disk, folder, '');
      const before = under(disk, folder);
      expect(exitOf(await choose(disk, second))).toBe(EXIT_DONE);
      expect([under(disk, folder), notesUnder(disk, besideOf(disk, folder)).length > 0]).toEqual([before, true]);
    });

    it('stops one whose folder it cannot tell, and writes nothing', async () => {
      const disk = withFolders(copyOf(MADE));
      lost(disk, folder, '');
      withoutFrontMatter(disk, folder);
      const before = under(disk, folder);
      for (const which of [first, second]) {
        const ran = await choose(disk, which);
        expect(exitOf(ran)).not.toBe(EXIT_DONE);
        expect(JSON.stringify([ran.outcome, ran.shown])).toContain(`${folder}/.sync-state.json is damaged, and nothing says any more whose files are in this folder.`);
      }
      expect([under(disk, folder), besideOf(disk, folder)]).toEqual([before, 'no second folder']);
    });
  });
}

describe('an update of every To Do list', () => {
  it('names a second list one time when the disk refuses its record', async () => {
    const [{ folder, second } = { folder: '', second: {} }] = TWINS.filter(({ kind }) => kind === 'todo');
    const disk = withFolders(copyOf(MADE));
    await choose(disk, second);
    const state = `${besideOf(disk, folder)}/.sync-state.json`;
    const readText: FilesFake['readText'] = async (path) => (path === state ? err({ kind: 'read-failed', path, message: 'EBUSY' }) : disk.readText(path));
    const ran = await update({ ...disk, readText }, NEXT_DAY, { every: ['todo'] });
    expect([exitOf(ran), ran.shown.split('EBUSY').length - 1]).toEqual([EXIT_DONE_WITH_FAILURES, 1]);
  });
});

describe('a prune of two sources of one name', () => {
  const FINDERS = { group: groupPrunes, todo: todoPrunes, team: teamPrunes, plan: planPrunes, notebook: notebookPrunes };
  const depsOf = (disk: FilesFake): TaskPruneDeps => {
    const deps = { files: disk, logger: createLoggerFake(), kbRoot: 'kb', timezone: 'UTC' };
    const ownerOf = createOwnerOf({ files: disk, kbRoot: 'kb', tree: async () => ok([]) });
    return { ...deps, ownerOf, sources: createListSyncedSources(deps) };
  };

  for (const { kind, folder, second } of TWINS.filter((one) => one.kind in FINDERS)) {
    it(`finds each ${kind} in its own folder`, async () => {
      const disk = withFolders(copyOf(MADE));
      await choose(disk, second);
      const found = await FINDERS[kind as keyof typeof FINDERS](depsOf(disk), '2026-12-02');
      expect(found.map(({ root }) => root).toSorted(compareText)).toEqual([folder, besideOf(disk, folder)]);
    });
  }

  it('knows the files that each of two group inboxes links to', async () => {
    const [{ folder, second } = { folder: '', second: {} }] = TWINS.filter(({ kind }) => kind === 'group');
    const disk = withFolders(copyOf(MADE));
    await choose(disk, second);
    for (const [root, link] of [
      [folder, 'd:one'],
      [besideOf(disk, folder), 'd:two'],
    ] as const) {
      const path = `${root}/.sync-state.json`;
      disk.written.set(path, (disk.written.get(path) ?? '').replace('"links": {}', `"links": { "${link}": "x" }`));
    }
    expect([...((await linkHolders(depsOf(disk), new Set())) ?? new Map()).keys()].toSorted(compareText)).toEqual(['d:one', 'd:two']);
  });
});

describe('two teams that version 0.3.0 mixed in one folder', () => {
  it('are two folders after the first update, and no note is deleted', async () => {
    const [{ folder, second } = { folder: '', second: {} }] = TWINS.filter(({ kind }) => kind === 'team');
    const disk = withFolders(copyOf(MADE));
    await choose(disk, second);
    const own = besideOf(disk, folder);
    const state = `${folder}/.sync-state.json`;
    const stateOf = (root: string): { readonly channels: Readonly<Record<string, unknown>> } =>
      JSON.parse((disk.written.get(`${root}/.sync-state.json`) ?? '').replaceAll(`${own}/`, `${folder}/`));
    disk.written.set(state, JSON.stringify({ ...stateOf(folder), channels: { ...stateOf(folder).channels, ...stateOf(own).channels } }));
    for (const [path, text] of Object.entries(under(disk, own))) {
      if (path.endsWith('Other.md')) disk.written.set(path.replace(own, folder), text);
      disk.written.delete(path);
    }
    const before = notesUnder(disk, folder);
    expect([before.some((path) => path.endsWith('Other.md')), besideOf(disk, folder)]).toEqual([true, 'no second folder']);

    const dry = await update(disk, NEXT_DAY, { dryRun: true });
    expect([dry.shown.includes('two teams with one name'), notesUnder(disk, folder)]).toEqual([false, before]);

    const ran = await update(disk);
    expect(exitOf(ran)).toBe(EXIT_DONE);
    expect(ran.shown).toContain('Teams/Leads held the channels of two teams with one name.');
    expect(disk.written.get('kb/_sync-report.md')).toContain('Teams/Leads held the channels of two teams with one name.');
    expect(ran.shown).toContain(`so this one has a folder of its own: ${own.slice('kb/'.length)}.`);
    expect(notesUnder(disk, folder)).toEqual(before);
    expect(notesUnder(disk, own).some((path) => path.endsWith('Other.md'))).toBe(true);
    expect([Object.keys(stateOf(folder).channels), Object.keys(stateOf(own).channels)]).toEqual([['c1'], ['c2']]);

    const next = await update(disk);
    expect([exitOf(next), next.shown.includes('one name')]).toEqual([EXIT_DONE, false]);
  });
});

describe('a site whose record was damaged', () => {
  const WORDS = 'Ask Ben first.';
  const [papers] = TWINS;
  const root = papers?.folder ?? '';

  it('keeps the words of a person in a library that a run did not read', async () => {
    const disk = withFolders(copyOf(MADE));
    const state = `${root}/.sync-state.json`;
    disk.written.set(state, (disk.written.get(state) ?? '').slice(0, -40));
    const notes = [`${root}/Documents/Plan.pdf.md`, `${root}/Specs/_Draft.pdf.md`];
    for (const note of notes) disk.written.set(note, `${(disk.written.get(note) ?? '').trimEnd()} ${WORDS}\n`);

    await choose(disk, { ...papers?.first, driveIds: [libraryId('Specs')] });
    expect(JSON.parse(disk.written.get('kb/.reread-sources.json') ?? '')).not.toStrictEqual([]);
    expect(exitOf(await update(disk, '2026-09-11T11:00:00Z'))).toBe(EXIT_DONE);

    const copies = [...disk.written].filter(([path, text]) => path.startsWith('kb/_archive/') && text.includes(WORDS)).map(([path]) => path);
    expect(copies.toSorted(compareText)).toEqual(notes.map((note) => note.replace('kb/', 'kb/_archive/2026-09-11/')));
    expect(JSON.parse(disk.written.get('kb/.reread-sources.json') ?? '')).toStrictEqual([]);
  });

  it('is found again when every source is chosen', async () => {
    const disk = withFolders(copyOf(MADE));
    lost(disk, root, '');
    expect(exitOf(await chooseAll(disk))).toBe(EXIT_DONE);
    expect(notesUnder(disk, root)).toEqual(notesUnder(MADE, root));
  });
});
