import { describe, expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
import { renderThreadCard } from '../domain/thread-card.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { mendCarried } from './mend-carried.ts';
import { createRepairs } from './repairs.ts';
import type { Repairs } from './repairs.ts';
import { withSteadyWrites } from './steady-files.ts';

const CUT = '_\\[Quoted reply chain removed — pass --keep-quoted true to include it\\]_';
const WHOLE = 'Yes, that works.\n\nOn Monday, Bo wrote:\n> Shall we meet?';
const AT = 'kb/Mail/_attachments';
const IN_ZIP = `${AT}/Papers/Offsite.eml.md`;
const CARD = `${AT}/Papers.zip.md`;

const noteOf = (stamp: string, body: string): string => `---\nlibrary: Mail\npath: a\nlast_modified: 1\n${stamp}\n---\n\n${body}\n`;
const cardOf = (text: string): string =>
  renderThreadCard({
    threadId: 't1',
    messageId: 'm1',
    filename: 'Papers.zip',
    sender: 'Jane Doe',
    received: '2026-12-23T09:30:00Z',
    zone: 'UTC',
    original: 'Papers/Papers.zip',
    body: `# Papers.zip\n\n2 files.\n\n- Offsite.eml — ${text}\n- Page.html — a page`,
  });
const LONG = '[Quoted reply chain removed — pass --keep-quoted true to include it]';

// The notes of version 0.3.0 that are made again from the disk, each with the files it is told by.
const NOTES = [
  {
    name: 'a mail that a saved mail carried',
    note: `${AT}/Fwd/Offsite.msg.md`,
    old: noteOf('original: ./Offsite.msg', `Yes, that works.\n\n${CUT}`),
    now: WHOLE,
    isExchanged: false,
    others: { [`${AT}/Fwd/Offsite.msg`]: 'raw' },
  },
  {
    name: 'a mail in a zip',
    note: IN_ZIP,
    old: noteOf('zip_entry: Offsite.eml', `Yes, that works.\n\n${CUT}`),
    now: WHOLE,
    isExchanged: false,
    others: { [`${AT}/Papers/Papers.zip`]: 'raw', [CARD]: cardOf(`Yes, that works. ${LONG}`) },
  },
  {
    name: 'a file of a zip with no text, whose sentence is put in plain words',
    note: `${AT}/Papers/Big.csv.md`,
    old: noteOf(
      'zip_entry: Big.csv',
      [
        'Yes, that works.\n\n',
        "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the `--max-cells` 50,000 render cap. ",
        'Raise the cap with `--max-cells <N>`, with `--output-path` to land a large render on disk; a workbook in OneDrive or SharePoint ',
        "also reads band-by-band through `get-excel-used-range`, then `get-excel-range --address 'A1:Cn'` per band._",
      ].join('')
    ),
    now: 'Yes, that works.\n\n_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._',
    isExchanged: true,
    others: { [`${AT}/Papers/Papers.zip`]: 'raw', [CARD]: 'a card' },
  },
] as const;

const mend = async (disk: FilesFake): Promise<Repairs> => {
  const reader = {
    localMarkdown: async () => ok(WHOLE),
    localArchive: async () =>
      ok([
        { path: 'Offsite.eml', text: WHOLE },
        { path: 'Page.html', text: 'a page' },
      ]),
  };
  const repairs = createRepairs();
  const files = withSteadyWrites(disk, { clock: createClockFake('2026-12-25T10:00:00Z'), kbRoot: 'kb', repairs });
  const done = await mendCarried({ files, reader, repairs, logger: createLoggerFake() }, [...disk.written.keys()]);
  if (done.refused.length > 0) throw new Error(JSON.stringify(done.refused));
  return repairs;
};

const archived = (note: string): string => note.replace('kb/', 'kb/_archive/2026-12-25/');

describe('the words that somebody wrote into a note that is made again from the disk', () => {
  for (const { name, note, old, now, others, isExchanged } of NOTES) {
    it(`are in the note or in a copy of the old one: ${name}`, async () => {
      const added = createFilesFake({ texts: { ...others, [note]: `${old}\nAsk Ben\n` } });
      await mend(added);
      expect(added.written.get(note)).toEndWith(`---\n\n${now}\n\nAsk Ben\n`);

      const named = createFilesFake({ texts: { ...others, [note]: old.replace('path: a', 'path: a\nmy note: mine') } });
      await mend(named);
      expect(named.written.get(note)).toContain('\nmy note: mine\n');
      expect([added.written.get(archived(note)), named.written.has(archived(note))]).toEqual([isExchanged ? undefined : `${old}\nAsk Ben\n`, false]);

      const held = old.replace('works', 'works, says Ben');
      const inside = createFilesFake({ texts: { ...others, [note]: held } });
      await mend(inside);
      expect(inside.written.get(note)).not.toBe(held);
      expect([inside.written.get(note)?.includes('Ben'), inside.written.get(archived(note))]).toEqual(isExchanged ? [true, undefined] : [false, held]);
    });
  }

  it('are looked for again by the next write, since a note that is made from itself can hold them alone', async () => {
    const [, zipped] = NOTES;
    const texts = { ...zipped.others, [CARD]: `${zipped.others[CARD]}\nAsk Ben\n` };
    const repairs = await mend(createFilesFake({ texts: { ...texts, [IN_ZIP]: `${zipped.old}\nAsk Ben\n` } }));

    expect([IN_ZIP, CARD].map(repairs.safeText)).toEqual([undefined, undefined]);
  });

  it('are looked for again in the note that a killed run left in the place of the card of a zip', async () => {
    const [, zipped] = NOTES;
    const left = noteOf('site: Mailbox', `# Papers.zip\n\n2 files.\n\n- Offsite.eml — Yes, that works. ${LONG}\n- Page.html — a page`);
    const disk = createFilesFake({ texts: { ...zipped.others, [IN_ZIP]: zipped.old, [CARD]: `${left}\nAsk Ben\n` } });
    const repairs = await mend(disk);

    expect(disk.written.get(CARD)).toContain('Shall we meet?');
    expect(disk.written.get(CARD)).toContain('Ask Ben');
    expect(repairs.safeText(CARD)).toBeUndefined();
  });

  it('are so in the card of the zip too', async () => {
    const [, zipped] = NOTES;
    const card = zipped.others[CARD];
    const texts = { ...zipped.others, [IN_ZIP]: zipped.old };
    const added = createFilesFake({ texts: { ...texts, [CARD]: `${card}\nAsk Ben\n` } });
    await mend(added);
    expect(added.written.get(CARD)).toContain('Shall we meet?');
    expect(added.written.get(CARD)).toEndWith('\n\nAsk Ben\n');
    expect(added.written.has(archived(CARD))).toBe(false);

    const held = card.replace('a page', 'a page, says Ben');
    const disk = createFilesFake({ texts: { ...texts, [CARD]: held } });
    await mend(disk);
    expect(disk.written.get(CARD)).not.toContain('says Ben');
    expect(disk.written.get(archived(CARD))).toBe(held);
  });
});
