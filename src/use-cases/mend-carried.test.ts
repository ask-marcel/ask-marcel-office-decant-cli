import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { mendCarried, unmended } from './mend-carried.ts';
import type { MendCarriedDeps, Mended } from './mend-carried.ts';
import type { ArchiveEntry } from './ports/drive-reader.ts';
import type { Files } from './ports/files.ts';

const CUT = '_\\[Quoted reply chain removed — pass --keep-quoted true to include it\\]_';
const WHOLE = 'Yes, that works.\n\nOn Monday, Bo wrote:\n> Shall we meet?';

const MAIL = 'kb/Docs/Fwd.eml/Offsite.msg';
const noteOf = (stamp: string, body: string): string => `---\nsource: https://example.com/x\n${stamp}\n---\n\n${body}\n`;
const MAIL_NOTE = noteOf('original: ./Offsite.msg', `Yes.\n\n${CUT}`);

const ZIP = 'kb/Mail/_attachments/Papers/Papers.zip';
const CARD = 'kb/Mail/_attachments/Papers.zip.md';
const IN_ZIP = 'kb/Mail/_attachments/Papers/in/Offsite.eml.md';
const PAGE = 'kb/Mail/_attachments/Papers/in/Page.html.md';

// The cards as version 0.3.0 wrote them, for a zip that a mail carried and for one that it linked to.
const LONG = '[Quoted reply chain removed — pass --keep-quoted true to include it]';
const HEAD_ATTACHED = [
  '---\nattachment_of: t1\nmessage_id: m1\nfilename: Papers.zip\nsender: Jane Doe\nreceived: "2026-12-23T09:30:00Z"\nbytes: 10\noriginal: Papers/Papers.zip\n---\n',
  '# Papers.zip\n',
  'Carried by Jane Doe on 2026-12-23. The file is [Papers.zip](Papers/Papers.zip).\n\n',
].join('\n');
const ATTACHED = `${HEAD_ATTACHED}# Papers.zip\n\n2 files.\n\n- in/Offsite.eml — Yes. ${LONG}\n- in/Page.html — a page\n\n`;
const HEAD_LINKED = [
  '---\nlinked_from: t1\ntitle: Papers.zip\nurl: https://example.com/papers\nin_message: "2026-12-23T09:30:00Z"\noriginal: Papers/Papers.zip\n---\n',
  '# Papers.zip\n',
  'Pointed at on 2026-12-23.\n\n',
].join('\n');
const linkedWith = (text: string): string => `${HEAD_LINKED}${text}\n`;
const ZIP_NOTES = {
  [ZIP]: 'raw',
  [IN_ZIP]: noteOf('zip_entry: in/Offsite.eml', `Yes.\n\n${CUT}`),
  [PAGE]: noteOf('zip_entry: in/Page.html', 'a page'),
  [CARD]: ATTACHED,
};
const ENTRIES: ReadonlyArray<ArchiveEntry> = [
  { path: 'in/Offsite.eml', text: `${WHOLE} [page](Page.html)` },
  { path: 'in/Page.html', text: 'a page' },
];

type Reads = Partial<MendCarriedDeps['reader']>;

const mend = async (
  files: Files,
  held: ReadonlyArray<string>,
  reads: Reads = {}
): Promise<{ readonly done: Mended; readonly read: ReadonlyArray<string>; readonly warned: ReadonlyArray<unknown> }> => {
  const read: string[] = [];
  const logger = createLoggerFake();
  const reader: MendCarriedDeps['reader'] = {
    localMarkdown: async (path) => {
      read.push(path);
      return reads.localMarkdown?.(path) ?? ok(WHOLE);
    },
    localArchive: async (path) => {
      read.push(path);
      return reads.localArchive?.(path) ?? ok(ENTRIES);
    },
  };
  return { done: await mendCarried({ files, logger, reader }, held), read, warned: logger.calls };
};

const holding = (texts: Readonly<Record<string, string>>, seed: FilesFakeSeed = {}): FilesFake => createFilesFake({ ...seed, texts });

const carried = (note = MAIL_NOTE, seed: FilesFakeSeed = {}): FilesFake => holding({ [MAIL]: 'raw', [`${MAIL}.md`]: note }, seed);

const HELD = [MAIL, `${MAIL}.md`];
const HELD_ZIP = Object.keys(ZIP_NOTES);

describe('a mail that a saved mail carried, with its quoted mails cut', () => {
  it('gets its whole text from the disk under the stamp it has, one time', async () => {
    const files = carried();

    expect((await mend(files, HELD)).done).toEqual({ mended: 1, refused: [] });
    expect(files.written.get(`${MAIL}.md`)).toBe(noteOf('original: ./Offsite.msg', WHOLE));
    expect((await mend(files, HELD)).read).toStrictEqual([]);
  });

  it('is not read when its note is whole, when the file is no mail, or when a part is not on record', async () => {
    const sheet = 'kb/Docs/Fwd.eml/Costs.xlsx';
    const files = holding({ [MAIL]: 'raw', [`${MAIL}.md`]: noteOf('a: b', 'whole'), [`${sheet}.md`]: MAIL_NOTE });

    expect((await mend(files, [...HELD, sheet, `${sheet}.md`])).read).toStrictEqual([]);
    expect((await mend(carried(), [`${MAIL}.md`])).read).toStrictEqual([]);
    expect((await mend(carried(), [MAIL])).read).toStrictEqual([]);
  });

  it('keeps its note when the new text is empty or lacks the same part', async () => {
    for (const text of [' \n', CUT]) {
      const files = carried();
      const { done } = await mend(files, HELD, { localMarkdown: async () => ok(text) });
      expect(done).toEqual({ mended: 0, refused: [] });
      expect(files.written.get(`${MAIL}.md`)).toBe(MAIL_NOTE);
    }
  });

  it('gets a longer text also when a mail in it speaks of a cut part itself', async () => {
    const files = carried();
    const text = `${WHOLE}\n> ${CUT}`;

    expect((await mend(files, HELD, { localMarkdown: async () => ok(text) })).done.mended).toBe(1);
    expect(files.written.get(`${MAIL}.md`)).toContain('Shall we meet?');
  });

  it('keeps its note when the file cannot be read, and that is only logged', async () => {
    const files = carried();
    const { done, warned } = await mend(files, HELD, { localMarkdown: async () => err({ kind: 'permanent', message: 'damaged' }) });

    expect(done).toEqual({ mended: 0, refused: [] });
    expect(JSON.stringify(warned)).toContain('mend.unread');
    expect(files.written.get(`${MAIL}.md`)).toBe(MAIL_NOTE);
  });

  it('leaves a note with no stamp, and one that is gone', async () => {
    const files = carried(CUT);

    expect((await mend(files, HELD)).done).toEqual({ mended: 0, refused: [] });
    expect(files.written.get(`${MAIL}.md`)).toBe(CUT);
    expect((await mend(holding({ [MAIL]: 'raw' }), HELD)).done).toEqual({ mended: 0, refused: [] });
  });

  it('is told to the caller when the disk does not give or does not take its note', async () => {
    const noWrite = await mend(carried(MAIL_NOTE, { failWritesMatching: MAIL }), HELD);
    const noRead = await mend(carried(MAIL_NOTE, { failReadWith: { kind: 'read-failed', path: MAIL, message: 'locked' } }), HELD);

    expect(noWrite.done).toEqual({ mended: 0, refused: [{ note: `${MAIL}.md`, reason: `write-failed: cannot write ${MAIL}.md` }] });
    expect(noRead.done.refused).toEqual([{ note: `${MAIL}.md`, reason: 'read-failed: locked' }]);
    expect(unmended('kb', noRead.done.refused)).toEqual([{ path: 'Docs/Fwd.eml/Offsite.msg.md', reason: 'its note could not be repaired: read-failed: locked' }]);
  });
});

describe('a mail that a zip held, with its quoted mails cut', () => {
  it('gets its whole text from the zip, with its links, and the card of the zip its new list under the lines it has', async () => {
    const files = holding(ZIP_NOTES);
    const { done, read } = await mend(files, HELD_ZIP);

    expect(done).toEqual({ mended: 1, refused: [] });
    expect(read).toEqual([ZIP]);
    expect(files.written.get(IN_ZIP)).toBe(noteOf('zip_entry: in/Offsite.eml', `${WHOLE} [page](Page.html.md)`));
    expect(files.written.get(PAGE)).toBe(ZIP_NOTES[PAGE] ?? '');
    expect(files.written.get(CARD)).toBe(
      `${HEAD_ATTACHED}# Papers.zip\n\n2 files.\n\n- in/Offsite.eml — Yes, that works. On Monday, Bo wrote: > Shall we meet? [page](Page.html)\n- in/Page.html — a page\n\n`
    );
    expect((await mend(files, HELD_ZIP)).read).toStrictEqual([]);
  });

  it('keeps the lines that somebody added below the list of the card, also a list of their own', async () => {
    const own = '\n\nMy own words.\n\n- one of mine\n';
    const files = holding({ ...ZIP_NOTES, [CARD]: `${ATTACHED.trimEnd()}${own}` });
    await mend(files, HELD_ZIP);

    expect(files.written.get(CARD)).toStartWith(`${HEAD_ATTACHED}# Papers.zip\n\n2 files.\n\n- in/Offsite.eml — Yes, that works.`);
    expect(files.written.get(CARD)).toEndWith(`- in/Page.html — a page${own}`);
  });

  it('gets its links with no wrapper of Outlook, and the list keeps saying how much of the zip was read', async () => {
    const files = holding(ZIP_NOTES);
    const wrapped = 'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fagenda&data=05';
    const entries = Object.assign([{ path: 'in/Offsite.eml', text: `${WHOLE} [agenda](${wrapped})` }], { totalEntries: 700 });
    await mend(files, HELD_ZIP, { localArchive: async () => ok(entries) });

    expect(files.written.get(IN_ZIP)).toContain('[agenda](https://example.com/agenda)');
    expect(files.written.get(CARD)).toContain('700');
  });

  it('gets its text from its own zip when another zip held a file of the same name', async () => {
    const other = 'kb/Mail/_attachments/Other/Other.zip';
    const files = holding({ ...ZIP_NOTES, [other]: 'raw', 'kb/Mail/_attachments/Other/in/Offsite.eml.md': noteOf('zip_entry: in/Offsite.eml', CUT) });
    const localArchive = async (path: string): Promise<Result<ReadonlyArray<ArchiveEntry>, never>> => ok([{ path: 'in/Offsite.eml', text: `the mail of ${path}` }]);

    expect((await mend(files, [...HELD_ZIP, ...[...files.written.keys()].filter((path) => path.includes('/Other/'))], { localArchive })).done.mended).toBe(2);
    expect(files.written.get(IN_ZIP)).toContain(`the mail of ${ZIP}`);
    expect(files.written.get('kb/Mail/_attachments/Other/in/Offsite.eml.md')).toContain(`the mail of ${other}`);
  });

  it('makes no list for a zip of a library, which has none', async () => {
    const files = holding(ZIP_NOTES);

    expect((await mend(files, [ZIP, IN_ZIP, PAGE])).done.mended).toBe(1);
    expect(files.written.get(CARD)).toBe(ATTACHED);
  });

  it('is left when the zip cannot be read, does not name it, or gives no text for it', async () => {
    const answers: ReadonlyArray<MendCarriedDeps['reader']['localArchive']> = [
      async () => err({ kind: 'protected', message: 'password' }),
      async () => ok([{ path: 'Offsite.eml', text: WHOLE }]),
      async () => ok([{ path: 'in/Offsite.eml', note: 'too large' }]),
    ];
    for (const localArchive of answers) {
      const files = holding(ZIP_NOTES);
      expect((await mend(files, HELD_ZIP, { localArchive })).done).toEqual({ mended: 0, refused: [] });
      expect(files.writeLog).toStrictEqual([]);
    }
  });

  it('is done by the next run when the disk refused the card, and no note was written then', async () => {
    const files = holding(ZIP_NOTES, { failWritesMatching: CARD });

    expect((await mend(files, HELD_ZIP)).done).toEqual({ mended: 0, refused: [{ note: CARD, reason: `write-failed: cannot write ${CARD}` }] });
    expect(files.writeLog).toStrictEqual([]);
  });

  it('is told to the caller when one note of the zip is refused, and the others are done', async () => {
    const files = holding(ZIP_NOTES);
    const locked: Files = { ...files, readText: async (path) => (path === PAGE ? err({ kind: 'read-failed', path, message: 'locked' }) : files.readText(path)) };

    expect((await mend(locked, HELD_ZIP)).done).toEqual({ mended: 1, refused: [{ note: PAGE, reason: 'read-failed: locked' }] });
  });
});

describe('the card of a zip that a message linked to', () => {
  const NO_LISTS = ['# Other.zip\n\n1 files.\n\n- a\n', '# Papers.zip\n\nTwo papers.\n\n- a\n', '# Papers.zip\n\n2 files.\n\nNot here.\n'];
  const withLinked = (card: string): FilesFake => holding({ ...ZIP_NOTES, [CARD]: card });

  it('gets the whole text of the file it shows, and keeps its address and every other line', async () => {
    const files = withLinked(linkedWith(`Yes.\n\n${CUT}`));

    expect((await mend(files, HELD_ZIP)).done).toEqual({ mended: 1, refused: [] });
    expect(files.written.get(CARD)).toBe(linkedWith(`${WHOLE} [page](Page.html.md)`));
  });

  it('has no wrapper of Outlook around a link, as the card and the list of a zip have none', async () => {
    const wrapped = (page: string): string => `https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2F${page}&data=05`;
    const entries = [{ path: 'in/Offsite.eml', text: `See ${wrapped('b')}` }];
    const note = noteOf('zip_entry: in/Offsite.eml', `See ${wrapped('a')}\n\n${CUT}`);
    for (const [card, now] of [
      [linkedWith(`See https://example.com/a\n\n${CUT}`), linkedWith('See https://example.com/b')],
      [ATTACHED, `${HEAD_ATTACHED}# Papers.zip\n\n1 files.\n\n- in/Offsite.eml — See https://example.com/b\n\n`],
    ] as const) {
      const files = holding({ ...ZIP_NOTES, [IN_ZIP]: note, [CARD]: card });
      await mend(files, HELD_ZIP, { localArchive: async () => ok(entries) });
      expect(files.written.get(CARD)).toBe(now);
    }
  });

  it('is exchanged also when the file it shows is not the first one that is made whole', async () => {
    const second = 'kb/Mail/_attachments/Papers/in/Venue.eml.md';
    const texts = { ...ZIP_NOTES, [second]: noteOf('zip_entry: in/Venue.eml', `The barn.\n\n${CUT}`), [CARD]: linkedWith(`The barn.\n\n${CUT}`) };
    const files = holding(texts);
    await mend(files, Object.keys(texts), { localArchive: async () => ok([...ENTRIES, { path: 'in/Venue.eml', text: 'The barn, all of it.' }]) });

    expect(files.written.get(CARD)).toBe(linkedWith('The barn, all of it.'));
  });

  it('stays as it is when it shows another file, a reason, or words that somebody added, and when it is gone', async () => {
    for (const card of [linkedWith('a page'), HEAD_LINKED, linkedWith(`Yes.\n\n${CUT}\n\nMy own words.`), '# Papers.zip\n\nPapers of the offsite.\n', ...NO_LISTS]) {
      const files = withLinked(card);
      expect((await mend(files, HELD_ZIP)).done.mended).toBe(1);
      expect(files.written.get(CARD)).toBe(card);
    }
    const files = holding(Object.fromEntries(Object.entries(ZIP_NOTES).filter(([path]) => path !== CARD)));
    expect((await mend(files, HELD_ZIP)).done).toEqual({ mended: 1, refused: [] });
    expect(files.written.has(CARD)).toBe(false);
  });

  it('is told to the caller when the disk does not give it, one time, and no note is written then', async () => {
    const files = holding(ZIP_NOTES);
    const locked: Files = { ...files, readText: async (path) => (path === CARD ? err({ kind: 'read-failed', path, message: 'locked' }) : files.readText(path)) };

    expect((await mend(locked, HELD_ZIP)).done).toEqual({ mended: 0, refused: [{ note: CARD, reason: 'read-failed: locked' }] });
    expect(files.writeLog).toStrictEqual([]);
  });
});

describe('a table that was too large for its note, with its file on the disk', () => {
  const TABLE = "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the `--max-cells` 50,000 render cap._";
  const PLAIN = '_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._';
  const CSV = 'kb/Docs/Fwd.eml/Seats.csv';
  const ROWS = 'kb/Mail/_attachments/Papers/Rows.csv.md';

  it('gets a sentence for its reader in its note and on the card, with no file read again and none counted', async () => {
    const files = holding({
      [CSV]: 'raw',
      [`${CSV}.md`]: noteOf('original: ./Seats.csv', TABLE),
      [ZIP]: 'raw',
      [ROWS]: noteOf('zip_entry: Rows.csv', TABLE),
      [CARD]: linkedWith(TABLE),
    });
    const { done, read } = await mend(files, [...files.written.keys()]);

    expect([done, read]).toEqual([{ mended: 0, refused: [] }, []]);
    expect(files.written.get(`${CSV}.md`)).toBe(noteOf('original: ./Seats.csv', PLAIN.replace('Open the file itself', 'Open the file beside this note')));
    expect(files.written.get(ROWS)).toBe(noteOf('zip_entry: Rows.csv', PLAIN));
    expect(files.written.get(CARD)).toBe(linkedWith(PLAIN));
  });

  it('is told to the caller when the disk does not give its note', async () => {
    const files = holding({ [CSV]: 'raw', [`${CSV}.md`]: TABLE }, { failReadWith: { kind: 'read-failed', path: CSV, message: 'locked' } });

    expect((await mend(files, [CSV, `${CSV}.md`])).done.refused).toEqual([{ note: `${CSV}.md`, reason: 'read-failed: locked' }]);
  });

  it('keeps its note when its file is not on the disk, since the table is still missing then', async () => {
    const files = holding({ [`${CSV}.md`]: noteOf('a: b', TABLE) });
    await mend(files, [`${CSV}.md`]);

    expect(files.writeLog).toStrictEqual([]);
  });
});

describe('the empty note of a zip that a saved mail carried', () => {
  const INNER = 'kb/Docs/Fwd.eml/Papers.zip';
  const EMPTY = '---\nsource: https://example.com/x\noriginal: ./Papers.zip\n---\n';

  it('gets what was read out of each file in the zip, one time', async () => {
    const files = holding({ [INNER]: 'raw', [`${INNER}.md`]: EMPTY });
    const { done, read } = await mend(files, [...files.written.keys()]);

    expect([done, read]).toEqual([{ mended: 1, refused: [] }, [INNER]]);
    expect(files.written.get(`${INNER}.md`)).toBe(noteOf('original: ./Papers.zip', `2 files.\n\n## in/Offsite.eml\n\n${WHOLE} [page](Page.html)\n\n## in/Page.html\n\na page`));
    expect((await mend(files, [...files.written.keys()])).read).toStrictEqual([]);
  });

  it('sends its reader to the zip beside it for a table that is too large', async () => {
    const files = holding({ [INNER]: 'raw', [`${INNER}.md`]: EMPTY });
    await mend(files, [INNER, `${INNER}.md`], {
      localArchive: async () => ok([{ path: 'a.csv', text: '_This sheet is too large for this note. Open the file itself to read it._' }]),
    });

    expect(files.written.get(`${INNER}.md`)).toContain('Open the file beside this note to read it.');
  });

  it('stays empty when the zip was only not read in time, and that is logged', async () => {
    const files = holding({ [INNER]: 'raw', [`${INNER}.md`]: EMPTY });
    const { done, warned } = await mend(files, [INNER, `${INNER}.md`], {
      localArchive: async () => err({ kind: 'permanent', message: 'the conversion took longer than 120 s and was stopped' }),
    });

    expect([done, files.writeLog]).toEqual([{ mended: 0, refused: [] }, []]);
    expect(JSON.stringify(warned)).toContain('mend.unread');
  });

  it('says so when the zip does not open, and stays when it is gone, has words or cannot be written', async () => {
    const localArchive = async (): Promise<Result<never, { readonly kind: 'permanent'; readonly message: string }>> =>
      err({ kind: 'permanent', message: 'not a valid zip archive' });
    const files = holding({ [INNER]: 'raw', [`${INNER}.md`]: EMPTY });
    expect((await mend(files, [INNER, `${INNER}.md`], { localArchive })).done).toEqual({ mended: 0, refused: [] });
    expect(files.written.get(`${INNER}.md`)).toBe(
      noteOf('original: ./Papers.zip', '_This zip could not be opened: it is damaged, or a password closes it. Open the file beside this note._')
    );

    const full = noteOf('original: ./Papers.zip', 'My own words.');
    const others: ReadonlyArray<Readonly<Record<string, string>>> = [{ [INNER]: 'raw' }, { [INNER]: 'raw', [`${INNER}.md`]: full }];
    for (const texts of others) {
      const kept = holding(texts);
      expect((await mend(kept, [INNER, `${INNER}.md`])).done).toEqual({ mended: 0, refused: [] });
      expect(kept.writeLog).toStrictEqual([]);
    }
    const locked = holding({ [INNER]: 'raw', [`${INNER}.md`]: EMPTY }, { failWritesMatching: INNER });
    expect((await mend(locked, [INNER, `${INNER}.md`])).done.refused).toHaveLength(1);
  });
});
