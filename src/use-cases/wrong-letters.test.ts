import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import { err, ok } from '../domain/result.ts';
import type { RetryEntry } from '../domain/retry-policy.ts';
import type { DriveState } from '../domain/site-state.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { mendPages, wrongPages } from './mend-carried.ts';
import type { MendCarriedDeps } from './mend-carried.ts';
import { createMendSources, createSyncMended } from './mend-sources.ts';
import type { MendedFirst } from './mend-sources.ts';
import { createRepairs } from './repairs.ts';
import { withSteadyWrites } from './steady-files.ts';
import { createSyncSite } from './sync-site.ts';
import type { SourceRun } from './sync-site.ts';

const ROOT = 'kb/SharePoint sites/Leads';
const STATE = `${ROOT}/.sync-state.json`;
const SITE = { id: 's1', name: 'Leads', webUrl: 'https://contoso.sharepoint.com/sites/x' };
const DATE = '2026-05-12T09:31:00Z';
const WRONG = 'Caf\uFFFD';
const OLD_NOTE = `---\nlibrary: Documents\nlast_modified: "${DATE}"\n---\n\n${WRONG}\n\nAsk Ana\n`;

const noteAt = (name: string): string => `${ROOT}/Documents/${name}.md`;

const item = (name: string): DriveItem => ({
  id: name,
  name,
  kind: 'file',
  size: 10,
  path: name,
  lastModified: DATE,
  cTag: 'c1',
  webUrl: `https://contoso.sharepoint.com/sites/x/${name}`,
});

const NAMES = ['Prices.csv', 'Page.html', 'Old.htm', 'Right.csv'];

const ITEMS = Object.fromEntries([...NAMES, 'Notes.txt'].map((name) => [name, item(name)]));

const refused: RetryEntry = { item: item('Notes.txt'), attempts: 3, reason: 'unrenderable: txt is not a convertible Office/text format.' };

const copied = (retry: DriveState['retry'] = {}): FilesFake => {
  const items = Object.fromEntries(NAMES.map((name) => [name, { path: name, cTag: 'c1', outputs: [noteAt(name)], modified: DATE }]));
  const drive = { name: 'Documents', deltaLink: 'c1', pending: [], items, retry, folders: {}, idsStamped: true };
  return createFilesFake({
    texts: {
      [STATE]: JSON.stringify({ version: 1, source: { kind: 'site', ...SITE }, lastRun: '', drives: { d1: drive } }),
      ...Object.fromEntries(NAMES.map((name) => [noteAt(name), OLD_NOTE])),
      [noteAt('Right.csv')]: 'Café\n',
    },
  });
};

type Ran = { readonly run: SourceRun; readonly asked: ReadonlyArray<string>; readonly rows: ReadonlyArray<unknown> };

const sync = async (disk: FilesFake, seed: DriveReaderSeed = {}): Promise<Ran> => {
  const markdown = Object.fromEntries([...NAMES, 'Notes.txt'].map((name) => [name, 'Café']));
  const reader = createDriveReaderFake({ items: ITEMS, markdown, ...seed });
  const rows: unknown[] = [];
  const clock = createClockFake();
  const repairs = createRepairs();
  const deps = { reader, repairs, files: withSteadyWrites(disk, { clock, kbRoot: 'kb', repairs }), clock, logger: createLoggerFake(), progress: createProgressFake() };
  const done = await createSyncSite({ ...deps, kbRoot: 'kb', timezone: 'UTC', convertFile: createConvertFile(deps) })({
    site: SITE,
    drives: [{ id: 'd1', name: 'Documents' }],
    maxBytes: 1024,
    dryRun: false,
    concurrency: 1,
    recordChanges: async (given) => {
      rows.push(...given);
      return ok(undefined);
    },
  });
  if (!done.ok) throw new Error(done.error.message);
  return { run: done.value, asked: reader.calls.filter((call) => call.startsWith('markdown:')), rows };
};

describe('a table or a page of a library that version 0.3.0 read in the wrong character set', () => {
  it('is read one more time, keeps the lines that somebody wrote into its note, and gives no row', async () => {
    const files = copied();
    const { run, asked, rows } = await sync(files);

    expect([asked.length, new Set(asked)]).toEqual([3, new Set(['markdown:Old.htm', 'markdown:Page.html', 'markdown:Prices.csv'])]);
    for (const name of ['Prices.csv', 'Page.html', 'Old.htm']) expect(files.written.get(noteAt(name))).toEndWith('---\n\nCafé\n\nAsk Ana\n');
    expect(run.remark).toStartWith('3 files of Leads, copied before,');
    expect([rows, files.moves]).toEqual([[], []]);
    expect((await sync(files)).asked).toStrictEqual([]);
  });

  it('is not asked for again when its new note has such signs too, and is not told as repaired', async () => {
    const files = copied();
    const { run } = await sync(files, { markdown: { 'Prices.csv': WRONG, 'Page.html': 'Café', 'Old.htm': 'Café' } });

    expect(run.remark).toStartWith('2 files of Leads, copied before,');
    expect((await sync(files)).asked).toStrictEqual([]);
  });

  it('keeps its note when Microsoft 365 does not have it any more', async () => {
    const files = copied();
    await sync(files, { items: {} });

    expect(files.written.get(noteAt('Prices.csv'))).toBe(OLD_NOTE);
  });
});

describe('a text of a library that version 0.3.0 refused three times', () => {
  it('is read now', async () => {
    const files = copied({ 'Notes.txt': refused });

    expect((await sync(files)).asked).toContain('markdown:Notes.txt');
    expect(files.written.get(noteAt('Notes.txt'))).toContain('Café');
  });

  it('is tried one time and not on each day when it is still refused', async () => {
    const files = copied({ 'Notes.txt': refused });
    const failItems: DriveReaderSeed['failItems'] = { 'Notes.txt': { kind: 'unrenderable', message: 'txt is not a convertible Office/text format.' } };

    expect((await sync(files, { failItems })).asked).toContain('markdown:Notes.txt');
    expect((await sync(files, { failItems })).asked).toStrictEqual([]);
  });
});

const PAGE = 'kb/Source/_attachments/Fwd/Prices.csv';
const HELD = [PAGE, `${PAGE}.md`];
const PAGE_NOTE = `---\noriginal: ./Prices.csv\n---\n\n${WRONG}\n`;

const mendOver = (files: FilesFake, text: Awaited<ReturnType<MendCarriedDeps['reader']['localMarkdown']>> = ok('Café')): MendCarriedDeps => ({
  files,
  logger: createLoggerFake(),
  reader: { localMarkdown: async () => text, localArchive: async () => ok([]) },
});

const holding = (note = PAGE_NOTE): FilesFake => createFilesFake({ texts: { [PAGE]: 'raw', [`${PAGE}.md`]: note } });

describe('a table that a saved mail carried and that version 0.3.0 read in the wrong character set', () => {
  it('is found by its note, but not the card of a file that a message carried', async () => {
    const card = 'kb/Source/_attachments/Prices.csv';

    expect(await wrongPages(holding(), HELD)).toEqual([{ file: PAGE, note: `${PAGE}.md` }]);
    expect(await wrongPages(holding('Café'), HELD)).toStrictEqual([]);
    expect(await wrongPages(createFilesFake(), HELD)).toStrictEqual([]);
    expect(await wrongPages(createFilesFake({ texts: { [`${card}.md`]: PAGE_NOTE } }), [card, `${card}.md`])).toStrictEqual([]);
  });

  it('counts as found when the disk does not give its note, is not told as made again when it was good, and stays refused till the disk gives it', async () => {
    const closed = createFilesFake({ failReadWith: { kind: 'read-failed', path: '', message: 'held open' } });
    const pages = await wrongPages(closed, HELD);

    expect(pages).toEqual([{ file: PAGE, note: `${PAGE}.md`, isUnread: true }]);
    expect(await mendPages(mendOver(closed), pages)).toEqual({ mended: 0, refused: [{ note: `${PAGE}.md`, reason: 'read-failed: held open' }] });
    expect(await mendPages(mendOver(holding('Café')), pages)).toEqual({ mended: 0, refused: [] });
    expect(await mendPages(mendOver(holding()), pages)).toEqual({ mended: 1, refused: [] });
  });

  it('is made again from the disk when the sync did not do it, and counted when it did', async () => {
    const files = holding();
    const pages = await wrongPages(files, HELD);

    expect(await mendPages(mendOver(files), pages)).toEqual({ mended: 1, refused: [] });
    expect(files.written.get(`${PAGE}.md`)).toBe(PAGE_NOTE.replace(WRONG, 'Café'));
    expect(await mendPages(mendOver(files, err({ kind: 'permanent', message: 'not asked' })), pages)).toEqual({ mended: 1, refused: [] });
  });

  it('keeps its note when the file gives no better text, and is no repair when its note is gone', async () => {
    const pages = await wrongPages(holding(), HELD);
    for (const text of [ok(`${WRONG}!`), ok(' '), err({ kind: 'permanent', message: 'damaged' } as const)]) {
      const files = holding();
      expect(await mendPages(mendOver(files, text), pages)).toEqual({ mended: 0, refused: [] });
      expect(files.written.get(`${PAGE}.md`)).toBe(PAGE_NOTE);
    }
    expect(await mendPages(mendOver(createFilesFake()), pages)).toEqual({ mended: 0, refused: [] });
  });

  it('is counted by the source whose sync did not bring it, one time, also when the run before stopped', async () => {
    const state = 'kb/Source/.sync-state.json';
    const thread: ThreadRecord = { folder: 't', conversationIds: ['c1'], file: 'n.md', messageIds: ['m1'], lastMessage: DATE, attachments: [], inlineImages: [], files: HELD };
    const files = createFilesFake({ texts: { [state]: serializeMailboxState({ ...emptyMailboxState(), threads: { t1: thread } }), [PAGE]: 'raw', [`${PAGE}.md`]: PAGE_NOTE } });
    const pass = createMendSources({ ...mendOver(files), kbRoot: 'kb' });
    const stopped = await pass.mailbox(state);
    const first = await pass.mailbox(state);

    expect([stopped.mended, first.mended, files.written.get(`${PAGE}.md`)]).toEqual([0, 0, PAGE_NOTE]);
    expect(await first.pagesLeft?.()).toEqual({ mended: 1, refused: [] });
    expect(files.written.get(`${PAGE}.md`)).toContain('Café');
    expect((await pass.mailbox(state)).pagesLeft).toBeUndefined();
  });

  it('is tried again by the next run and named while the disk refuses its note', async () => {
    const state = 'kb/Source/.sync-state.json';
    const thread: ThreadRecord = { folder: 't', conversationIds: ['c1'], file: 'n.md', messageIds: ['m1'], lastMessage: DATE, attachments: [], inlineImages: [], files: HELD };
    const texts = { [state]: serializeMailboxState({ ...emptyMailboxState(), threads: { t1: thread } }), [PAGE]: 'raw', [`${PAGE}.md`]: PAGE_NOTE };
    const files = createFilesFake({ texts, failWritesMatching: 'Prices.csv.md' });
    const mendFirst = async (): Promise<MendedFirst> => createMendSources({ ...mendOver(files), kbRoot: 'kb' }).mailbox(state);
    const source: SourceRun = {
      id: 'm',
      kind: 'mailbox',
      source: 'Mailbox',
      summary: { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
      notes: { skipped: [], failed: [], givenUp: [], archived: [] },
    };

    for (let run = 1; run <= 2; run += 1) {
      const done = await createSyncMended({ kbRoot: 'kb', mendFirst, sync: async () => ok(source) })({ dryRun: false });
      expect(done).toMatchObject({ ok: true, value: { summary: { failed: 1 }, notes: { failed: [{ path: 'Source/_attachments/Fwd/Prices.csv.md' }] } } });
    }
  });

  it('is counted for a library, whose saved mail is gone at the source', async () => {
    const [file, note] = [`${ROOT}/Documents/Fwd.eml/Prices.csv`, `${ROOT}/Documents/Fwd.eml/Prices.csv.md`];
    const items = { m1: { path: 'Fwd.eml', cTag: 'c1', outputs: [`${ROOT}/Documents/Fwd.eml/Fwd.eml.md`, file, note], modified: DATE } };
    const drive = { name: 'Documents', deltaLink: 'c1', pending: [], items, retry: {}, folders: {}, idsStamped: true };
    const texts = { [STATE]: JSON.stringify({ version: 1, source: { kind: 'site', ...SITE }, lastRun: '', drives: { d1: drive } }), [note]: PAGE_NOTE };
    const files = createFilesFake({ texts });
    const { run } = await sync(files, { items: {} });

    expect(run.remark).toStartWith('1 file of Leads,');
    expect(files.written.get(note)).toBe(PAGE_NOTE.replace(WRONG, `converted ${file}`));
  });
});
