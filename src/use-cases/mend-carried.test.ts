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
const LIST = 'kb/Mail/_attachments/Papers.zip.md';
const IN_ZIP = 'kb/Mail/_attachments/Papers/in/Offsite.eml.md';
const PAGE = 'kb/Mail/_attachments/Papers/in/Page.html.md';
const ZIP_NOTES = {
  [ZIP]: 'raw',
  [IN_ZIP]: noteOf('zip_entry: in/Offsite.eml', `Yes.\n\n${CUT}`),
  [PAGE]: noteOf('zip_entry: in/Page.html', 'a page'),
  [LIST]: 'old list',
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
    expect(unmended('kb', noRead.done.refused)).toEqual([{ path: 'Docs/Fwd.eml/Offsite.msg.md', reason: 'the quoted mails could not be put in its note: read-failed: locked' }]);
  });
});

describe('a mail that a zip held, with its quoted mails cut', () => {
  it('gets its whole text from the zip, with its links, and the list of the zip is made again', async () => {
    const files = holding(ZIP_NOTES);
    const { done, read } = await mend(files, HELD_ZIP);

    expect(done).toEqual({ mended: 1, refused: [] });
    expect(read).toEqual([ZIP]);
    expect(files.written.get(IN_ZIP)).toBe(noteOf('zip_entry: in/Offsite.eml', `${WHOLE} [page](Page.html.md)`));
    expect(files.written.get(PAGE)).toBe(ZIP_NOTES[PAGE] ?? '');
    expect(files.written.get(LIST)).toStartWith('# Papers.zip\n\n2 files.\n\n- in/Offsite.eml — Yes, that works. On Monday, Bo wrote: > Shall we meet?');
    expect((await mend(files, HELD_ZIP)).read).toStrictEqual([]);
  });

  it('gets its links with no wrapper of Outlook, and the list keeps saying how much of the zip was read', async () => {
    const files = holding(ZIP_NOTES);
    const wrapped = 'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fagenda&data=05';
    const entries = Object.assign([{ path: 'in/Offsite.eml', text: `${WHOLE} [agenda](${wrapped})` }], { totalEntries: 700 });
    await mend(files, HELD_ZIP, { localArchive: async () => ok(entries) });

    expect(files.written.get(IN_ZIP)).toContain('[agenda](https://example.com/agenda)');
    expect(files.written.get(LIST)).toContain('700');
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
    expect(files.written.get(LIST)).toBe('old list');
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

  it('is done by the next run when the disk refused the list, and no note was written then', async () => {
    const files = holding(ZIP_NOTES, { failWritesMatching: LIST });

    expect((await mend(files, HELD_ZIP)).done).toEqual({ mended: 0, refused: [{ note: LIST, reason: `write-failed: cannot write ${LIST}` }] });
    expect(files.writeLog).toStrictEqual([]);
  });

  it('is told to the caller when one note of the zip is refused, and the others are done', async () => {
    const files = holding(ZIP_NOTES);
    const locked: Files = { ...files, readText: async (path) => (path === PAGE ? err({ kind: 'read-failed', path, message: 'locked' }) : files.readText(path)) };

    expect((await mend(locked, HELD_ZIP)).done).toEqual({ mended: 1, refused: [{ note: PAGE, reason: 'read-failed: locked' }] });
  });
});
