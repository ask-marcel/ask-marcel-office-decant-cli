import { describe, expect, it } from 'bun:test';
import { goneItem } from '../domain/drive-item.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import type { RetryEntry } from '../domain/retry-policy.ts';
import type { DriveState } from '../domain/site-state.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderFake, DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { Files } from './ports/files.ts';
import { err } from '../domain/result.ts';
import { createConvertFile } from './convert-file.ts';
import { createSyncSite } from './sync-site.ts';
import type { SourceRun, SyncSiteInput } from './sync-site.ts';

const ROOT = 'kb/SharePoint sites/Leads';
const STATE = `${ROOT}/.sync-state.json`;
const SITE = { id: 's1', name: 'Leads', webUrl: 'https://contoso.sharepoint.com/sites/x' };
const TABLE = "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the `--max-cells` 50,000 render cap._";
const QUOTED = '_\\[Quoted reply chain removed — pass --keep-quoted true to include it\\]_';
const DATE = '2026-05-12T09:31:00Z';
const BUSY = { kind: 'throttled', message: 'slow down' } as const;

const NAMES = { i1: 'Stock.csv', i2: 'Offsite.msg', i3: 'Plan.docx', i4: 'Small.csv' } as const;
type Id = keyof typeof NAMES;

const noteAt = (id: Id): string => `${ROOT}/Documents/${NAMES[id]}.md`;

const item = (id: Id, over: Partial<DriveItem> = {}): DriveItem => ({
  id,
  name: NAMES[id],
  kind: 'file',
  size: 4096,
  path: NAMES[id],
  lastModified: DATE,
  cTag: 'c1',
  webUrl: `https://contoso.sharepoint.com/sites/x/${NAMES[id]}`,
  ...over,
});

const ITEMS = { i1: item('i1'), i2: item('i2'), i3: item('i3'), i4: item('i4') };

const BODIES: Readonly<Record<Id, string>> = { i1: TABLE, i2: `Yes.\n\n${QUOTED}`, i3: `A manual of the tool.\n\n${QUOTED}`, i4: '| a | b |' };

// What version 0.3.0 left: each note with its part cut, and no mark in the state.
const copied = (over: Partial<DriveState> = {}, seed: FilesFakeSeed = {}): FilesFake => {
  const ids = Object.keys(NAMES) as ReadonlyArray<Id>;
  const items = Object.fromEntries(ids.map((id) => [id, { path: NAMES[id], cTag: 'c1', outputs: [noteAt(id)], modified: DATE }]));
  const drive = { name: 'Documents', deltaLink: 'c1', pending: [], items, retry: {}, folders: {}, idsStamped: true, ...over };
  return createFilesFake({
    ...seed,
    texts: {
      [STATE]: JSON.stringify({ version: 1, source: { kind: 'site', ...SITE }, lastRun: '', drives: { d1: drive } }),
      ...Object.fromEntries(ids.map((id) => [noteAt(id), `---\npath: ${NAMES[id]}\n---\n\n${BODIES[id]}\n`])),
    },
  });
};

type Ran = { readonly run: SourceRun; readonly reader: DriveReaderFake; readonly rows: ReadonlyArray<unknown> };

const sync = async (files: Files, seed: DriveReaderSeed = {}, over: Partial<SyncSiteInput> & { readonly now?: string } = {}): Promise<Ran> => {
  const { now, ...input } = over;
  const reader = createDriveReaderFake({ items: ITEMS, ...seed });
  const rows: unknown[] = [];
  const deps = { reader, files, clock: createClockFake(...(now === undefined ? [] : [now])), logger: createLoggerFake(), progress: createProgressFake() };
  const done = await createSyncSite({ ...deps, kbRoot: 'kb', timezone: 'UTC', convertFile: createConvertFile(deps) })({
    site: SITE,
    drives: [{ id: 'd1', name: 'Documents' }],
    maxBytes: 1024 * 1024,
    dryRun: false,
    concurrency: 1,
    recordChanges: async (given) => {
      rows.push(...given);
      return { ok: true, value: undefined };
    },
    ...input,
  });
  if (!done.ok) throw new Error(`${done.error.cause}: ${done.error.message}`);
  return { run: done.value, reader, rows };
};

const asked = (reader: DriveReaderFake): ReadonlyArray<string> => reader.calls.filter((call) => /:i\d$/.test(call));

const driveIn = (files: FilesFake): DriveState => JSON.parse(files.written.get(STATE) ?? '').drives.d1;

describe('a table or a mail of a library whose note lacks a part', () => {
  it('is asked for one more time, and not again after that', async () => {
    const files = copied();
    const first = await sync(files);
    const second = await sync(files);

    expect(files.written.get(noteAt('i1'))).toContain('converted i1');
    expect(files.written.get(noteAt('i2'))).toContain('converted i2');
    expect(asked(first.reader).filter((call) => call.startsWith('item:'))).toEqual(['item:i1', 'item:i2']);
    expect(first.run.summary).toMatchObject({ converted: 2, failed: 0, archived: 0 });
    expect(first.run.remark).toBe('2 files of Leads, copied before, lacked a part of their text or could not be read well. They were read again.');
    expect(driveIn(files).lacking).toStrictEqual([]);
    expect(asked(second.reader)).toStrictEqual([]);
    expect(second.run.remark).toBeUndefined();
  });

  it('is asked for one time when it is a saved mail, and told as repaired only when it has more files now', async () => {
    const outputs = [`${ROOT}/Documents/Fwd.eml/Fwd.eml.md`];
    const entry = (id: string): DriveState['items'] => ({ [id]: { path: 'Fwd.eml', cTag: 'c1', outputs, modified: DATE } });
    const words = 'Subject: Fwd\nContent-Type: multipart/mixed; boundary="B"\n\n--B\n\nHi\n--B';
    const mails = [`${words}\nContent-Type: text/csv; name="Seats.csv"\n\na;b\n--B--`, `${words}--`];

    for (const [at, remark] of ['1 file of Leads, copied before,', undefined].entries()) {
      const files = copied({ items: entry('i5') });
      files.written.set(`${ROOT}/Documents/Fwd.eml/Fwd.eml.md`, '---\npath: Fwd.eml\n---\n\nHi\n');
      const mail = { ...ITEMS.i1, id: 'i5', name: 'Fwd.eml', path: 'Fwd.eml' };
      const { run, reader, rows } = await sync(files, { items: { i5: mail }, bytes: { i5: new TextEncoder().encode(mails[at]) } });
      expect([asked(reader), rows]).toEqual([['item:i5', 'bytes:i5'], []]);
      expect(run.remark?.slice(0, 31)).toBe(remark);
      expect(asked((await sync(files)).reader)).toStrictEqual([]);
    }
  });

  it('is not told as repaired when its new note still lacks the part, and is not asked for each day', async () => {
    const files = copied();
    const first = await sync(files, { markdown: { i1: TABLE } });

    expect(files.written.get(noteAt('i1'))).toContain('Table omitted');
    expect(first.run.remark).toStartWith('1 file of Leads, copied before,');
    expect(asked((await sync(files)).reader)).toStrictEqual([]);
  });

  it('leaves a whole note and every other kind of file as it is', async () => {
    const files = copied();
    const before = [files.written.get(noteAt('i3')), files.written.get(noteAt('i4'))];
    await sync(files);

    expect([files.written.get(noteAt('i3')), files.written.get(noteAt('i4'))]).toEqual(before);
  });

  it('gives no row in the change file, and no copy in the archive', async () => {
    const files = copied();

    expect((await sync(files)).rows).toStrictEqual([]);
    expect(files.moves).toStrictEqual([]);
  });

  it('is not read by id when the run lists the whole library, and is written again also when it is older than the first day', async () => {
    const files = copied();
    const { run, reader } = await sync(files, { pages: [{ items: [ITEMS.i1, ITEMS.i2, ITEMS.i4], skipped: 0, deltaLink: 'c2' }] }, { since: '2026-08-01' });

    expect(run.summary.converted).toBe(2);
    expect(reader.calls).not.toContain('item:i1');
  });

  it('goes to the archive with its note when the sweep says that it is gone', async () => {
    const files = copied();
    const { run } = await sync(files, { pages: [{ items: [goneItem('i1')], skipped: 0, deltaLink: 'c2' }] });

    expect(run.summary).toMatchObject({ converted: 1, archived: 1 });
    expect(files.moves.map((move) => move.from)).toEqual([noteAt('i1')]);
    expect(driveIn(files).lacking).toStrictEqual([]);
  });

  it('is asked for also when the note of a saved mail holds raw HTML', async () => {
    const files = copied({ items: { i5: { path: 'Rich.eml', cTag: 'c1', outputs: ['kb/Rich.eml.md'], modified: DATE } } });
    files.written.set('kb/Rich.eml.md', '---\npath: Rich.eml\n---\n\n**Subject:** Rich\n\n<html><body><p>Hi</p>\n');

    const { run, reader } = await sync(files, { items: { i5: { ...ITEMS.i1, id: 'i5', name: 'Rich.eml', path: 'Rich.eml' } } });

    expect(asked(reader)).toEqual(['item:i5', 'bytes:i5']);
    expect(run.remark).toStartWith('1 file of Leads,');
  });

  it('is not counted when it cannot be opened without a password now', async () => {
    const { run } = await sync(copied(), { failItems: { i1: { kind: 'protected', message: 'password' } } });

    expect(run.remark).toStartWith('1 file of Leads');
  });

  it('is only counted by a dry run', async () => {
    const files = copied();
    const before = new Map(files.written);

    expect((await sync(files, {}, { dryRun: true })).run.summary.queued).toBe(2);
    expect(files.written).toEqual(before);
  });

  it('waits until the queue of a stopped run is done, and is not forgotten', async () => {
    const files = copied({ pending: [{ kind: 'convert', item: ITEMS.i4 }] });
    const resumed = await sync(files);

    expect(asked(resumed.reader)).toEqual(['markdown:i4']);
    expect(driveIn(files).lacking).toBeUndefined();
    expect((await sync(files)).run.summary.converted).toBe(2);
  });

  it('is counted by the run that ends it, when the run before was stopped in the middle', async () => {
    const files = copied({ lacking: ['i1', 'i2'], pending: [{ kind: 'convert', item: ITEMS.i2 }] });
    files.written.set(noteAt('i1'), 'whole');

    expect((await sync(files)).run.remark).toBe('1 file of Leads, copied before, lacked a part of its text or could not be read well. It was read again.');
    expect(driveIn(files).lacking).toEqual(['i1']);
  });
});

describe('a file that lacks a part and that Microsoft 365 does not give', () => {
  it('keeps the note it has when it is gone, and is not asked for again', async () => {
    const files = copied();
    const before = files.written.get(noteAt('i1'));
    const { run } = await sync(files, { items: { i2: ITEMS.i2 } });

    expect(files.written.get(noteAt('i1'))).toBe(before ?? '');
    expect(run.summary).toMatchObject({ converted: 1, failed: 0, archived: 0 });
    expect(asked((await sync(files)).reader)).toStrictEqual([]);
  });

  it('is named as failed and asked for in three runs, and then one time a day until it comes', async () => {
    const files = copied();
    const refused: DriveReaderSeed = { failItemReads: { i1: { kind: 'permanent', message: 'no access' } } };
    const first = await sync(files, refused, { now: '2026-12-01T08:00:00Z' });
    await sync(files, refused, { now: '2026-12-01T09:00:00Z' });
    await sync(files, refused, { now: '2026-12-01T10:00:00Z' });
    const sameDay = await sync(files, {}, { now: '2026-12-01T11:00:00Z' });
    const nextDay = await sync(files, {}, { now: '2026-12-02T08:00:00Z' });

    expect(first.run.notes.failed).toEqual([{ path: 'Stock.csv', reason: 'permanent: no access' }]);
    expect(first.run.summary).toMatchObject({ converted: 1, failed: 1 });
    expect(asked(sameDay.reader)).toStrictEqual([]);
    expect(nextDay.run.summary).toMatchObject({ converted: 1, failed: 0 });
    expect(files.written.get(noteAt('i1'))).toContain('converted i1');
    expect(driveIn(files).lacking).toStrictEqual([]);
  });

  it('leaves the other files for the next run when Microsoft 365 is busy, with no try counted for them', async () => {
    const files = copied();
    const { run, reader } = await sync(files, { failItemReads: { i1: BUSY } });

    expect(reader.calls).not.toContain('item:i2');
    expect(run.summary).toMatchObject({ converted: 0, failed: 1 });
    expect(driveIn(files).lacking).toEqual(['i1', 'i2']);
    expect(Object.keys(driveIn(files).unplaced ?? {})).toEqual(['i1']);
    expect((await sync(files)).run.summary.converted).toBe(2);
  });

  it('ends the library when the sign-in ended', async () => {
    expect(sync(copied(), { failItemReads: { i1: { kind: 'auth', message: 'signed out' } } })).rejects.toThrow('auth: signed out');
  });

  it('keeps its note and gets the ordinary tries when its text is refused', async () => {
    const files = copied();
    const before = files.written.get(noteAt('i1'));
    const { run } = await sync(files, { failItems: { i1: BUSY } });

    expect(files.written.get(noteAt('i1'))).toBe(before ?? '');
    expect(run.summary).toMatchObject({ converted: 1, failed: 1 });
    expect(run.remark).toStartWith('1 file of Leads');
    const next = await sync(files);
    expect(next.run.remark).toStartWith('1 file of Leads');
    expect(asked(next.reader)).not.toContain('item:i1');
    expect(files.written.get(noteAt('i1'))).toContain('converted i1');
  });

  it('keeps its note when it is larger than the cap now, and is not asked for again', async () => {
    const files = copied();
    const before = files.written.get(noteAt('i1'));
    const { run } = await sync(files, { items: { ...ITEMS, i1: item('i1', { size: 2 * 1024 * 1024 }) } });

    expect(files.written.get(noteAt('i1'))).toBe(before ?? '');
    expect(run.summary).toMatchObject({ converted: 1, skipped: 0 });
    expect(driveIn(files).lacking).toStrictEqual([]);
  });
});

describe('the look for the notes that lack a part', () => {
  it('leaves a file that waits for another try to that try', async () => {
    const waits: RetryEntry = { item: ITEMS.i1, attempts: 3, reason: 'ooxml zip parse failed' };
    const files = copied({ retry: { i1: waits } });

    expect(asked((await sync(files)).reader)).toEqual(['item:i2', 'markdown:i2']);
  });

  it('takes a note that the disk does not give now for one to read again, and not one that is gone', async () => {
    const files = copied();
    files.written.delete(noteAt('i2'));
    const locked: Files = { ...files, readText: async (path) => (path === noteAt('i4') ? err({ kind: 'read-failed', path, message: 'locked' }) : files.readText(path)) };

    expect(asked((await sync(locked)).reader)).toEqual(['item:i1', 'item:i4', 'markdown:i1', 'markdown:i4']);
  });

  it('forgets a file that the library no longer holds', async () => {
    const files = copied({ lacking: ['i1', 'gone'] });
    await sync(files, { failItemReads: { i1: BUSY } });

    expect(driveIn(files).lacking).toEqual(['i1']);
  });
});

describe('a mail that a saved mail of a library carried', () => {
  const carriedIn = (library: string): string => `${ROOT}/${library}/Fwd.eml/Offsite.msg`;
  const library = (name: string): Partial<DriveState> => ({
    name,
    deltaLink: 'c1',
    pending: [],
    retry: {},
    folders: {},
    items: { f1: { path: 'Fwd.eml', cTag: 'c1', modified: DATE, outputs: [carriedIn(name), `${carriedIn(name)}.md`] } },
  });
  const TWO = { Documents: 'd1', Archive: 'd2' };
  const drives = Object.entries(TWO).map(([name, id]) => ({ id, name }));
  const cut = `---\npath: Fwd.eml\n---\n\n${QUOTED}\n`;
  const holding = (seed: FilesFakeSeed = {}): FilesFake =>
    createFilesFake({
      ...seed,
      texts: {
        [STATE]: JSON.stringify({
          version: 1,
          source: { kind: 'site', ...SITE },
          lastRun: '',
          drives: Object.fromEntries(Object.entries(TWO).map(([name, id]) => [id, library(name)])),
        }),
        ...Object.fromEntries(Object.keys(TWO).map((name) => [`${carriedIn(name)}.md`, cut])),
      },
    });

  it('is made whole from the disk one time, and the line counts every library', async () => {
    const files = holding();
    const first = await sync(files, {}, { drives });
    files.written.set(`${carriedIn('Documents')}.md`, cut);
    const second = await sync(files, {}, { drives });

    expect(first.run.remark).toStartWith('2 files of Leads');
    expect(files.written.get(`${carriedIn('Archive')}.md`)).toContain(`converted ${carriedIn('Archive')}`);
    expect(first.rows).toStrictEqual([]);
    expect(second.reader.calls.filter((call) => call.startsWith('localMarkdown:'))).toStrictEqual([]);
  });

  it('is named as failed while the disk refuses its note, and the next run tries it again', async () => {
    const files = holding({ failWritesMatching: `${carriedIn('Archive')}.md` });
    const { run } = await sync(files, {}, { drives });
    const again = await sync(files, {}, { drives });

    expect(run.notes.failed.map((entry) => entry.path)).toEqual(['SharePoint sites/Leads/Archive/Fwd.eml/Offsite.msg.md', 'Fwd.eml']);
    expect(again.reader.calls).toContain(`localMarkdown:${carriedIn('Archive')}`);
    expect(again.reader.calls).not.toContain(`localMarkdown:${carriedIn('Documents')}`);
  });
});
