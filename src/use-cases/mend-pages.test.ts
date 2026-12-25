import { describe, expect, it } from 'bun:test';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { MailboxState } from '../domain/mail-state.ts';
import { ok } from '../domain/result.ts';
import { renderThreadCard } from '../domain/thread-card.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { wrongPages } from './mend-carried.ts';
import { createMendSources } from './mend-sources.ts';
import type { MendedFirst } from './mend-sources.ts';

const STATE = 'kb/Source/.sync-state.json';
const PAGE = 'kb/Source/_attachments/Fwd/Prices.csv';
const MAIL = 'kb/Source/_attachments/Fwd/Offsite.eml';
const CARD = 'kb/Source/t/_attachments/Stock.csv';
const DATE = '2026-05-12T09:31:00Z';
const CUT = '[Quoted reply chain removed — pass --keep-quoted true to include it]';
const TABLE = "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the `--max-cells` 50,000 render cap._";

const NOTES = {
  [`${PAGE}.md`]: '---\noriginal: ./Prices.csv\n---\n\n| Caf\uFFFD |\n',
  [`${MAIL}.md`]: `---\noriginal: ./Offsite.eml\n---\n\nYes.\n\n${CUT}\n`,
  [`${CARD}.md`]: renderThreadCard({ threadId: 't1', messageId: 'm1', filename: 'Stock.csv', received: DATE, zone: 'UTC', body: TABLE }),
};

const stateOf = (names: ReadonlyArray<string>, over: Partial<MailboxState> = {}): string => {
  const files = names.flatMap((name) => (name === CARD ? [`${name}.md`] : [name, `${name}.md`]));
  const thread = { folder: 't', conversationIds: ['c1'], file: 'kb/Source/note.md', messageIds: ['m1'], lastMessage: DATE, attachments: [], inlineImages: [], files };
  return serializeMailboxState({ ...emptyMailboxState(), threads: { t1: thread }, ...over });
};

const holding = (state: string, seed: FilesFakeSeed = {}): FilesFake => createFilesFake({ ...seed, texts: { ...NOTES, [PAGE]: 'raw', [MAIL]: 'raw', [STATE]: state } });

const mendIn = async (files: FilesFake): Promise<MendedFirst> => {
  const reader = { localMarkdown: async () => ok('| Café |'), localArchive: async () => ok([]) };
  return createMendSources({ files, logger: createLoggerFake(), reader, kbRoot: 'kb' }).mailbox(STATE);
};

const saved = (files: FilesFake): unknown => JSON.parse(files.written.get(STATE) ?? '');

describe('a table of a saved mail that the sync may still bring', () => {
  it('is found in each kind that has letters of its own', async () => {
    const pages = ['a.csv', 'b.htm', 'c.html', 'd.txt'].map((name) => `kb/Source/_attachments/Fwd/${name}`);
    const files = createFilesFake({ texts: Object.fromEntries(pages.map((page) => [`${page}.md`, 'Caf\uFFFD'])) });

    expect(
      (
        await wrongPages(
          files,
          pages.flatMap((page) => [page, `${page}.md`])
        )
      ).map((page) => page.file)
    ).toEqual(pages.slice(0, 3));
  });

  it('is marked as done in the state that the sync saved, and only after the sync', async () => {
    const files = holding(stateOf([PAGE]));
    const { pagesLeft } = await mendIn(files);
    expect(saved(files)).not.toHaveProperty('carriedMended');

    files.written.set(STATE, stateOf([PAGE], { lastRun: '2026-12-25' }));
    expect(await pagesLeft?.()).toEqual({ mended: 1, refused: [] });
    expect(saved(files)).toMatchObject({ lastRun: '2026-12-25', carriedMended: true });
  });

  it('is not marked while the disk refuses the note of another file of the source, or of the table', async () => {
    for (const failWritesMatching of ['Offsite.eml.md', 'Prices.csv.md']) {
      const files = holding(stateOf([PAGE, MAIL]), { failWritesMatching });
      const { pagesLeft } = await mendIn(files);
      await pagesLeft?.();

      expect(saved(files)).not.toHaveProperty('carriedMended');
    }
  });

  it('is made whole when the state cannot be read after the sync, which is left as it is', async () => {
    const files = holding(stateOf([PAGE]));
    const { pagesLeft } = await mendIn(files);
    files.written.set(STATE, '{');

    expect(await pagesLeft?.()).toEqual({ mended: 1, refused: [] });
    expect(files.written.get(STATE)).toBe('{');
  });
});

describe('a source that was asked for its cut files before', () => {
  it('is not asked for them again, and its state is not written for nothing', async () => {
    const files = holding(stateOf([PAGE, CARD], { cutAsked: true }));
    const { pagesLeft } = await mendIn(files);

    expect(files.writeLog).toStrictEqual([]);
    expect(await pagesLeft?.()).toEqual({ mended: 1, refused: [] });
    expect(await mendIn(files)).toEqual({ mended: 0, refused: [] });
  });

  it('was asked for each cut card', async () => {
    const files = holding(stateOf([CARD]));

    expect((await mendIn(files)).later).toBeDefined();
    expect(saved(files)).toMatchObject({ cutAsked: true, carriedMended: true });
  });
});
