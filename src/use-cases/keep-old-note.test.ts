import { describe, expect, it } from 'bun:test';
import { textHash } from '../domain/content-hash.ts';
import { renderLinkCard } from '../domain/link-card.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { refusingReads } from '../test-helpers/refusing-reads.ts';
import type { Files } from './ports/files.ts';
import { createRepairs } from './repairs.ts';
import type { Repairs } from './repairs.ts';
import { withSteadyWrites } from './steady-files.ts';

const NOTE = 'kb/Docs/Prices.csv.md';
const COPY = 'kb/_archive/2026-12-25/Docs/Prices.csv.md';
const OLD = '---\nlibrary: Docs\nlast_modified: 1\n---\n\n| Caf\uFFFD, ask Ana |\n';
const NEW = '---\nlibrary: Docs\nlast_modified: 1\n---\n\n| Café |\n';

const named = (...paths: ReadonlyArray<string>): Repairs => {
  const repairs = createRepairs();
  repairs.name(paths);
  return repairs;
};

const steady = (disk: FilesFake, repairs = named(NOTE)): Files => withSteadyWrites(disk, { clock: createClockFake('2026-12-25T10:00:00Z'), kbRoot: 'kb', repairs });

const holding = (held: string, seed: FilesFakeSeed = {}): FilesFake => createFilesFake({ ...seed, texts: { [NOTE]: held } });

describe('a note that was read in the wrong character set, with a word that somebody wrote into a line of the file', () => {
  it('goes to the archive as a copy, and the new one takes its place', async () => {
    const disk = holding(OLD);

    expect(await steady(disk).writeText(NOTE, NEW)).toEqual({ ok: true, value: undefined });
    expect([disk.written.get(COPY), disk.written.get(NOTE)]).toEqual([OLD, NEW]);
    expect(disk.moves).toStrictEqual([]);
  });

  it('never takes the place of another copy of the same day', async () => {
    const disk = createFilesFake({ texts: { [NOTE]: OLD, [COPY]: 'mine' } });
    await steady(disk).writeText(NOTE, NEW);

    expect([disk.written.get(COPY), disk.written.get('kb/_archive/2026-12-25-2/Docs/Prices.csv.md')]).toEqual(['mine', OLD]);
  });

  it('takes the same copy of the same day for its own, which a run left that was stopped before it wrote the note', async () => {
    const [disk, repairs] = [createFilesFake({ texts: { [NOTE]: OLD, [COPY]: OLD } }), named(NOTE)];
    await steady(disk, repairs).writeText(NOTE, NEW);

    expect([...disk.written.entries()]).toEqual([
      [NOTE, NEW],
      [COPY, OLD],
    ]);
    expect(repairs.copies()).toEqual([COPY]);
  });

  it('gets no second copy when an earlier day has one, but a new one of today when the prune of this run deletes that day', async () => {
    const earlier = COPY.replace('2026-12-25', '2026-12-20');
    const other = COPY.replace('2026-12-25', '2026-12-19');
    const own = `${NEW}\nAsk Ben\n`;
    for (const [firstKept, held, told, writes] of [
      ['', OLD, [earlier], [NOTE]],
      ['2026-12-20', OLD, [earlier], [NOTE]],
      ['2026-12-21', OLD, [COPY], [COPY, NOTE]],
      ['', own, [], []],
      ['2026-12-21', own, [COPY], [COPY]],
    ] as const) {
      const [disk, repairs] = [
        createFilesFake({ texts: { [NOTE]: held, [earlier]: held, [other]: 'mine' }, directories: { 'kb/_archive': ['2026-12-19', '2026-12-20'] } }),
        named(NOTE),
      ];
      repairs.keepArchiveFrom(firstKept);
      await steady(disk, repairs).writeText(NOTE, NEW);

      expect(disk.writeLog).toEqual([...writes]);
      expect(repairs.copies()).toEqual([...told]);
    }
  });

  it('stays as it is when the copy cannot be written', async () => {
    const disk = holding(OLD, { failWritesMatching: '_archive' });

    expect(await steady(disk).writeText(NOTE, NEW)).toMatchObject({ ok: false, error: { kind: 'write-failed' } });
    expect(disk.written.get(NOTE)).toBe(OLD);
  });

  it('stays as it is for the whole run when the disk did not give it one time, for a repair and for any other write', async () => {
    for (const repairs of [named(NOTE), createRepairs()]) {
      const disk = holding(OLD);
      const files = steady(refusingReads(disk, NOTE, 1), repairs);
      expect((await files.readText(NOTE)).ok).toBe(false);
      expect((await files.readText(NOTE)).ok).toBe(true);
      for (const text of [NEW, OLD]) expect(await files.writeText(NOTE, text)).toEqual({ ok: false, error: { kind: 'write-failed', path: NOTE, message: 'held open' } });
      expect(disk.written.get(NOTE)).toBe(OLD);

      disk.written.delete(NOTE);
      expect(await files.writeText(NOTE, NEW)).toEqual({ ok: true, value: undefined });
      expect(await files.writeText(NOTE, NEW.replace('Café', 'Cafés'))).toEqual({ ok: true, value: undefined });
    }
  });

  it('stays as it is when the disk does not give it, and only a missing one is written', async () => {
    const [disk, repairs] = [holding(OLD), named(NOTE)];
    const closed: FilesFake = { ...disk, readText: async (path) => ({ ok: false, error: { kind: 'read-failed', path, message: 'held open' } }) };

    expect(await steady(closed, repairs).writeText(NOTE, NEW)).toEqual({ ok: false, error: { kind: 'write-failed', path: NOTE, message: 'held open' } });
    expect([...disk.written.entries()]).toEqual([[NOTE, OLD]]);
    expect(await steady(closed, createRepairs()).writeText(NOTE, NEW)).toEqual({ ok: false, error: { kind: 'write-failed', path: NOTE, message: 'held open' } });

    const empty = createFilesFake();
    expect(await steady(empty, repairs).writeText(NOTE, NEW)).toEqual({ ok: true, value: undefined });
    expect([...empty.written.entries()]).toEqual([[NOTE, NEW]]);
  });
});

describe('a note with no word of a person', () => {
  it('leaves no copy, and one that is new is written as it comes', async () => {
    const disk = holding(OLD.replace(', ask Ana', ''));
    await steady(disk).writeText(NOTE, NEW);
    await steady(disk).writeText('kb/Docs/Other.csv.md', 'one\r\ntwo \uFFFD\r\n');

    expect([...disk.written.entries()]).toEqual([
      [NOTE, NEW],
      ['kb/Docs/Other.csv.md', 'one\ntwo \uFFFD\n'],
    ]);
  });

  it('is one with a time of its sync, which no other text has', async () => {
    const disk = createFilesFake({ texts: { 'kb/a.txt': '---\nsynced_at: 1\n---\n', 'kb/a.md': '---\nsynced_at: 1\n---\n' } });
    for (const path of ['kb/a.txt', 'kb/a.md']) await steady(disk).writeText(path, '---\nsynced_at: 2\n---\n');

    expect([disk.written.get('kb/a.txt'), disk.written.get('kb/a.md')]).toEqual(['---\nsynced_at: 2\n---\n', '---\nsynced_at: 1\n---\n']);
  });
});

describe('a card over which the converter writes its own note, and then the new card comes', () => {
  const cardWith = (body: string): string =>
    renderLinkCard({
      threadId: 't',
      title: 'Prices.csv',
      url: 'https://contoso.sharepoint.com/a',
      inMessage: '2026-05-12T09:31:00Z',
      zone: 'UTC',
      lastModified: '1',
      modifiedBy: 'Ana',
      body,
    });
  const [held, converted, next] = [cardWith('| Caf\uFFFD |'), '---\nlibrary: Docs\nlast_modified: 1\n---\n\n| Café |\n', cardWith('| Café |')];

  const after = async (card: string): Promise<ReadonlyArray<readonly [string, string]>> => {
    const disk = holding(card);
    const files = steady(disk);
    for (const text of [converted, next, converted, next]) await files.writeText(NOTE, text);
    return [...disk.written.entries()];
  };

  it('leaves one copy when somebody changed a value or gave a property, and none else', async () => {
    expect(await after(held)).toEqual([[NOTE, next]]);
    for (const own of [held.replace('modified_by: Ana', 'modified_by: Ben'), held.replace('\n---\n', '\ntags: a\n---\n')]) {
      expect(await after(own)).toEqual([
        [NOTE, next],
        [COPY, own],
      ]);
    }
  });
});

describe('a note that no repair names', () => {
  it('is written over as it comes, with no copy, also one that a repair of the source before named', async () => {
    const before = named(NOTE);
    before.restart();
    for (const repairs of [named(), named('kb/Docs/Other.md'), before]) {
      const disk = holding(`${OLD}\nAsk Ben\n`);
      await steady(disk, repairs).writeText(NOTE, NEW);

      expect([...disk.written.entries()]).toEqual([[NOTE, NEW]]);
    }
  });

  it('is so for each file that is not a note', async () => {
    const disk = createFilesFake({ texts: { 'kb/a.csv': 'mine' } });
    await steady(disk, named('kb/a.csv')).writeText('kb/a.csv', 'one');

    expect([...disk.written.entries()]).toEqual([['kb/a.csv', 'one']]);
  });
});

describe('the copies of a repair', () => {
  it('are told one time each, and only those that were written', async () => {
    const repairs = named(NOTE);
    await steady(holding(OLD, { failWritesMatching: '_archive' }), repairs).writeText(NOTE, NEW);
    expect(repairs.copies()).toStrictEqual([]);

    repairs.name([NOTE]);
    const files = steady(holding(OLD), repairs);
    for (const text of [NEW, NEW.replace('Café', 'Thé'), NEW]) await files.writeText(NOTE, text);

    expect(repairs.copies()).toEqual([COPY]);
    repairs.restart();
    expect(repairs.copies()).toStrictEqual([]);
  });
});

describe('a note with a line that somebody added', () => {
  it('keeps the line at its end when the repair writes the note more than one time', async () => {
    const held = `${NEW}\nAsk Ben\n`;
    const disk = holding(held);
    const files = steady(disk);
    for (const more of ['one', 'two']) await files.writeText(NOTE, `${NEW}\n${more}\n`);

    expect([...disk.written.entries()]).toEqual([
      [NOTE, `${NEW}\ntwo\n\nAsk Ben\n`],
      [COPY, held],
    ]);
  });

  it('is copied and not written when nothing else is new, since a later write does not look for the line', async () => {
    const held = '---\nlibrary: Docs\nlast_modified: 1\n---\n\nYes.\n\nAsk Ben\n';
    const disk = holding(held);

    expect(await steady(disk).writeText(NOTE, held.replace('\n\nAsk Ben', ''))).toEqual({ ok: true, value: undefined });
    expect(disk.writeLog).toEqual([COPY]);
    expect(disk.written.get(COPY)).toBe(held);
  });
});

describe('the text of a note that is safe to write over', () => {
  const CARD = 'kb/a/_linked/Old.msg.md';
  const cardOf = (body: string): string =>
    renderLinkCard({
      threadId: 't',
      title: 'Old.msg',
      url: 'https://contoso.sharepoint.com/Old.msg',
      inMessage: '2026-09-08T09:00:00Z',
      zone: 'UTC',
      lastModified: '2026-09-08T09:00:00Z',
      body,
    });
  const RAW = '---\nsource: https://contoso.sharepoint.com/Old.msg\n---\n\nYes.\n';
  const own = `${NEW}\nAsk Ben\n`;

  it('is written over with no look when a run before said that exactly this text is safe, and with a look when it is another one', async () => {
    for (const [held, copies] of [
      [OLD, []],
      [`${OLD}\nAsk Ben\n`, [COPY]],
    ] as const) {
      const [disk, repairs] = [holding(held), createRepairs()];
      repairs.name([NOTE], [], [{ note: NOTE, text: textHash(OLD) }]);
      await steady(disk, repairs).writeText(NOTE, NEW);

      expect(repairs.copies()).toEqual([...copies]);
      expect(disk.written.get(NOTE)).toContain('| Café |');
      expect(repairs.safeText(NOTE)).toBe(textHash(disk.written.get(NOTE) ?? ''));
    }
  });

  it('is the one on the disk after a write, also one with the words of a person, which are in a copy then, but none when the disk refused it', async () => {
    const after = async (held: string, next: string, over: Partial<Files> = {}): Promise<string | undefined> => {
      const [disk, repairs] = [holding(held), named(NOTE)];
      await steady({ ...disk, ...over }, repairs).writeText(NOTE, next);
      return repairs.safeText(NOTE);
    };

    expect(await after(OLD, NEW)).toBe(textHash(NEW));
    expect(await after(NEW, NEW)).toBe(textHash(NEW));
    expect(await after(own, NEW)).toBe(textHash(own));
    const later = NEW.replace('last_modified: 1', 'last_modified: 1\nsynced_at: 2026-12-25T10:00:00Z');
    const before = later.replace('T10', 'T09');
    expect(await after(before, later)).toBe(textHash(before));
    expect(await after(`${before}\nAsk Ben\n`, later)).toBe(textHash(`${before}\nAsk Ben\n`));
  });

  it('is not one that the disk did not take', async () => {
    for (const repairs of [named(NOTE), createRepairs()]) {
      const disk = holding(NEW);
      const full: FilesFake = {
        ...disk,
        writeText: async (path, text) => (path === NOTE ? { ok: false, error: { kind: 'write-failed', path, message: 'full' } } : disk.writeText(path, text)),
      };
      await steady(full, repairs).writeText(NOTE, NEW.replace('Café', 'Cafés'));
      expect(repairs.safeText(NOTE)).toBeUndefined();
    }
  });

  it('is not known of a card whose text came from the note of a killed run, into which somebody can have written', async () => {
    const [disk, repairs] = [createFilesFake({ texts: { [CARD]: `${RAW}\nAsk Ann\n` } }), named(CARD)];
    await steady(disk, repairs).writeText(CARD, cardOf('Yes.\n\nAsk Ann'));

    expect(disk.written.get(CARD)).toContain('Ask Ann');
    expect([repairs.copies(), repairs.safeText(CARD)]).toEqual([[], undefined]);
  });

  it('is known of a card only when its text did not come from an unsafe card itself', async () => {
    const card = `${cardOf('Yes.\n\nAsk Ann')}`;
    for (const isNamed of [true, false]) {
      const [disk, repairs] = [createFilesFake({ texts: { [CARD]: card } }), isNamed ? named(CARD) : createRepairs()];
      await steady(disk, repairs).writeText(CARD, card);
      expect(repairs.safeText(CARD)).toBeUndefined();
      repairs.makeSafe(CARD, card);
      await steady(disk, repairs).writeText(CARD, card);
      expect(repairs.safeText(CARD)).toBe(textHash(card));
    }
  });

  it('is known of a card that the converter wrote first, and of one that is new', async () => {
    for (const texts of [undefined, { [CARD]: cardOf('Yes.') }]) {
      const [disk, repairs] = [createFilesFake({ texts }), named(CARD)];
      await steady(disk, repairs).writeText(CARD, RAW);
      await steady(disk, repairs).writeText(CARD, cardOf('Yes.'));
      expect(repairs.safeText(CARD)).toBe(textHash(cardOf('Yes.')));
      expect(repairs.copies()).toStrictEqual([]);
    }
  });

  it('is not known of a card that no repair names and that takes the place of an unknown one, nor of a file that is no note', async () => {
    const [disk, repairs] = [createFilesFake({ texts: { [CARD]: cardOf('Yes. Ask Ann.') } }), createRepairs()];
    await steady(disk, repairs).writeText(CARD, cardOf('Yes.'));
    await steady(disk, repairs).writeText('kb/a.json', '{}');
    const closed: FilesFake = { ...disk, readText: async (path) => ({ ok: false, error: { kind: 'read-failed', path, message: 'held open' } }) };
    await steady(closed, repairs).writeText('kb/b.md', cardOf('Yes.'));

    expect([CARD, 'kb/a.json', 'kb/b.md'].map(repairs.safeText)).toEqual([undefined, undefined, undefined]);
  });
});
