import { describe, expect, it } from 'bun:test';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { MEETING, SOURCES, copiesOf, holding, message, run, waiting, withoutMarks, worldOf } from '../test-helpers/repair-world.ts';
import type { Source, World } from '../test-helpers/repair-world.ts';

// Each kind of fault that a repair can have, tried in each source.
const SAYS = 'in which somebody had written';
const reportOf = (files: FilesFake): string => files.written.get('kb/_sync-report.md') ?? '';
const asideOf = (files: FilesFake): ReadonlyArray<string> => [...files.written.keys()].filter((path) => path.includes('/_archive/'));

const HEAD = '**Subject:** Offsite\n**From:** Ana';
const PAGE = '<html><body><p>Yes.</p>\n<p>Subject: Offsite</p>\n<p>From: Ana</p>\n<p>Shall we meet?</p></body></html>';
const READ = `${HEAD}\n\nYes.\n\n${HEAD}\n\nShall we meet?`;

describe('a saved mail that quotes a mail with the same subject', () => {
  for (const source of SOURCES.filter(({ note }) => note !== 'Saved.eml' && note !== 'Seats.csv')) {
    it(`leaves no copy when nobody wrote in it, and has the lines below it: ${source.name}`, async () => {
      const old = (note: string): string => note.replace(/Yes\.[^]*$/, `${HEAD}\n\n${PAGE}\n\n[Quoted reply chain removed — pass --keep-quoted true to include it]\n`);
      const clean = await holding(source, old);
      await run(clean.files, {}, worldOf(READ));
      expect(clean.files.written.get(clean.path)).toContain('Yes.\n\n**Subject:** Offsite');
      expect(reportOf(clean.files)).not.toContain(SAYS);
      expect(copiesOf(clean.files)).not.toContain(clean.held);

      const own = await holding(source, (note) => `${old(note)}\nAsk Ben\n`);
      await run(own.files, {}, worldOf(READ));
      expect(own.files.written.get(own.path)).toEndWith('Shall we meet?\n\nAsk Ben\n');
      expect(copiesOf(own.files)).toContain(own.held);
    });
  }
});

const BUSY = { kind: 'throttled', message: 'busy' } as const;
// The note of the mail, the meeting or the day itself.
const NOTE = /\/(?:offsite|Offsite|Offsite\/2026-09-08)\.md$/;
const DAYS = ['10', '11', '12', '13', '14', '15'];

// What refuses the list of the files of each source on that day, while the item changes each day.
const refusing = (day: string): World => {
  const changed = { ...message, subject: `Offsite ${day}` };
  return {
    ...worldOf('Yes.\n\n> Shall we meet?'),
    now: `2026-09-${day}T10:00:00Z`,
    mail: { failAttachmentList: BUSY, conversations: { c1: [changed], 'g1|c1': [changed] } },
    calendar: { events: { e1: { ...MEETING, location: `Room ${day}` } }, failListing: ['e1'] },
    chat: { failLinks: { 'https://contoso.sharepoint.com/sites/papers/Notes.msg': BUSY } },
  };
};

describe('a list of files that is refused for days', () => {
  for (const source of SOURCES.filter(({ note, state }) => note.endsWith('.msg') && !state.includes('SharePoint'))) {
    it(`has one copy of a note at most, and the words are in it: ${source.name}`, async () => {
      const { files } = await waiting(source);
      // Each older note of a day goes to the archive, also one with no word of a person.
      const isDay = source.ask.chats === true;
      const note = [...files.written.keys()].find((path) => NOTE.test(path)) ?? '';
      const own = `${files.written.get(note) ?? ''}\nAsk Ben\n`;
      files.written.set(note, own);
      let told = 0;
      for (const day of DAYS) {
        await run(files, {}, refusing(day));
        if ((reportOf(files).split('\n## ')[1] ?? '').includes(SAYS)) told += 1;
      }

      expect(copiesOf(files).filter((text) => text === own)).toHaveLength(1);
      expect(asideOf(files).filter((path) => path.endsWith(note.slice('kb/'.length)))).toHaveLength(isDay ? 2 : 1);
      expect(told).toBe(1);
    });
  }
});

// The state of an item that version 0.3.0 gave up after three tries.
const givenUp = (state: string): string =>
  JSON.stringify(
    JSON.parse(withoutMarks(state), (key, value: unknown) =>
      typeof value === 'object' && value !== null && 'attempts' in value ? { ...value, attempts: 3, asked: undefined } : value
    )
  );

type Refused = { readonly kind: 'throttled' | 'transient' | 'permanent'; readonly message: string };
const REFUSED: ReadonlyArray<Refused> = [BUSY, { kind: 'transient', message: 'no answer' }, { kind: 'permanent', message: 'BadRequest: it is broken' }];

const failing = (source: Source, refused: Refused): World => ({
  ...worldOf('Yes.'),
  mail: source.note === 'Notes.msg' ? {} : { failCalls: { attachmentMarkdown: refused, attachmentBytes: refused } },
  drive: { failItems: { i1: refused } },
  calendar: { ...worldOf('Yes.', [{ id: 'e1', removed: false }]).calendar, failAttachments: ['a1'] },
});

describe('a file that version 0.3.0 gave up and that comes at last', () => {
  for (const source of SOURCES.filter(({ state }) => !state.includes('SharePoint'))) {
    it(`leaves no copy when nobody wrote in a note: ${source.name}`, async () => {
      for (const [refused, isOwn] of REFUSED.flatMap((one) => [[one, false] as const, [one, true] as const])) {
        const reason = `${refused.kind}: ${refused.message}`;
        const { files } = await holding(source, (note) => `${note} `);
        files.written.clear();
        await run(files, { ...source.ask, command: 'sync' }, failing(source, refused));
        files.written.set(source.state, givenUp(files.written.get(source.state) ?? ''));
        const notes = [...files.written].filter(([path]) => path.endsWith('.md') && !(path.split('/').at(-1) ?? '').startsWith('_'));
        const own = notes.map(([path, text]) => [path, text.replace(reason, `${reason} Ask Ben.`)] as const).filter(([, text]) => text.includes('Ask Ben'));
        if (source.note !== 'Talk.msg' || !source.state.includes('Calendar')) expect(own.length).toBeGreaterThan(0);
        if (isOwn) for (const [path, text] of own) files.written.set(path, text);
        await run(files, {}, { ...worldOf('Yes.'), now: '2026-09-11T10:00:00Z' });

        expect(files.written.get(source.state)).not.toContain('"attempts"');
        expect(reportOf(files).includes(SAYS)).toBe(isOwn && own.length > 0);
        for (const [, text] of isOwn ? own : []) expect(copiesOf(files)).toContain(text);
      }
    });
  }
});

describe('a file that version 0.3.0 gave up and that is refused in other words before it comes', () => {
  for (const source of SOURCES.filter(({ state }) => !state.includes('SharePoint'))) {
    it(`leaves no copy when nobody wrote in a note: ${source.name}`, async () => {
      const { files } = await holding(source, (note) => `${note} `);
      files.written.clear();
      await run(files, { ...source.ask, command: 'sync' }, failing(source, BUSY));
      files.written.set(source.state, givenUp(files.written.get(source.state) ?? ''));
      const told: string[] = [];
      for (const day of ['11', '12', '13', '14']) {
        const world = day < '13' ? failing(source, { kind: 'transient', message: 'other words' }) : worldOf('Yes.');
        await run(files, {}, { ...world, now: `2026-09-${day}T10:00:00Z` });
        if (reportOf(files).includes(SAYS)) told.push(day);
      }

      expect(files.written.get(source.state)).not.toContain('"attempts"');
      expect(told).toStrictEqual([]);
    });
  }
});

describe('a source whose state the disk refuses once a note was copied', () => {
  for (const source of SOURCES) {
    it(`says on the screen and in the report, one time, that a note was copied: ${source.name}`, async () => {
      const { files, held } = await holding(source, (note) => `${note}\nAsk Ben\n`);
      const shown = await run(files, {}, { ...worldOf('Yes.\n\n> Shall we meet?'), isFull: true });

      expect(copiesOf(files)).toEqual([held]);
      expect([shown, reportOf(files)].map((text) => text.split('1 note in which somebody had written was written again.').length - 1)).toEqual([1, 1]);
    });
  }
});

describe('a chat day that a repair writes with the same text', () => {
  it('stays as it is, with the lines below it and no copy', async () => {
    const source = SOURCES.find(({ ask }) => ask.chats === true);
    if (source === undefined) throw new Error('no source');
    const { files } = await waiting(source);
    const note = [...files.written.keys()].find((path) => NOTE.test(path)) ?? '';
    const own = `${(files.written.get(note) ?? '').trimEnd()}\n\nAsk Ben\n`;
    files.written.set(note, own);
    await run(files, {}, worldOf('Yes.\n\n> Shall we meet?'));

    expect(files.written.get(source.state)).not.toContain('"again"');
    expect(files.written.get(note)).toBe(own);
    expect(asideOf(files).filter((path) => path.endsWith(note.slice('kb/'.length)))).toStrictEqual([]);
  });
});
