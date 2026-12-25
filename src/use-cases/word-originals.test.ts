import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import { err, ok } from '../domain/result.ts';
import { parseSiteState, serializeSiteState } from '../domain/site-state.ts';
import type { DriveState } from '../domain/site-state.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { ATTACHMENTS_STORE, CONV, message, run as renderThread } from '../test-helpers/thread-harness.ts';
import { createConvertFile } from './convert-file.ts';
import type { DriveReader } from './ports/drive-reader.ts';
import { createSyncSite } from './sync-site.ts';
import type { SourceRun } from './sync-site.ts';

const SITE = { id: 'contoso,1,2', name: 'Northwind', webUrl: 'https://tenant.sharepoint.com/sites/northwind' };
const STATE = 'kb/SharePoint sites/Northwind/.sync-state.json';
const LIBRARY = 'kb/SharePoint sites/Northwind/Documents';
const ARCHIVE = 'kb/_archive/2026-07-23/SharePoint sites/Northwind/Documents';
const WORD = `${LIBRARY}/Plan.docx`;
const NOTE = `${WORD}.md`;

const item = (over: Partial<DriveItem> = {}): DriveItem => ({
  id: 'w1',
  name: 'Plan.docx',
  kind: 'file',
  size: 4096,
  path: 'Plan.docx',
  lastModified: '2026-05-12T09:31:00Z',
  cTag: 'c1',
  webUrl: 'https://tenant.sharepoint.com/sites/northwind/Plan.docx',
  ...over,
});

const copied = (outputs: ReadonlyArray<string>): Record<string, string> => ({
  [STATE]: serializeSiteState({
    version: 1,
    source: { kind: 'site', ...SITE },
    lastRun: '2026-07-22T09:00:00Z',
    drives: {
      d1: {
        name: 'Documents',
        deltaLink: 'cursor-1',
        pending: [],
        items: { w1: { path: 'Plan.docx', cTag: 'c1', outputs, modified: '2026-05-12T09:31:00Z' } },
        retry: {},
        folders: {},
      },
    },
  }),
  ...Object.fromEntries(outputs.map((path) => [path, 'as it was'])),
});

type Ran = { readonly files: FilesFake; readonly calls: ReadonlyArray<string>; readonly drive: DriveState | undefined; readonly synced: SourceRun | undefined };

const sync = async (texts: Record<string, string>, items: ReadonlyArray<DriveItem>, over: (files: FilesFake) => Partial<DriveReader> = () => ({})): Promise<Ran> => {
  const files = createFilesFake({ texts });
  const fake = createDriveReaderFake({ pages: [{ items, skipped: 0, deltaLink: 'cursor-2' }] });
  const reader = { ...fake, ...over(files) };
  const clock = createClockFake();
  const shared = { reader, files, clock, logger: createLoggerFake(), progress: createProgressFake() };
  const result = await createSyncSite({ ...shared, kbRoot: 'kb', timezone: 'UTC', convertFile: createConvertFile(shared) })({
    site: SITE,
    drives: [{ id: 'd1', name: 'Documents' }],
    maxBytes: 50 * 1024 * 1024,
    concurrency: 1,
    dryRun: false,
  });
  const state = parseSiteState(JSON.parse(files.written.get(STATE) ?? '{}'));
  return { files, calls: fake.calls, drive: state.ok ? state.value.drives['d1'] : undefined, synced: result.ok ? result.value : undefined };
};

const REFUSAL = err({ kind: 'transient' as const, status: 503, message: 'busy' });

describe('the original of a Word file in a library', () => {
  it('a new file has its original beside its note, and both are recorded', async () => {
    const { files, drive } = await sync({}, [item()]);

    expect(files.binary.get(WORD)).toEqual(new TextEncoder().encode('bytes w1'));
    expect(files.written.get(NOTE)).toContain('original: ./Plan.docx');
    expect(drive?.items['w1']?.outputs).toEqual([WORD, NOTE]);
  });

  it.each([
    ['Plan.doc', true],
    ['Plan.docm', true],
    ['Plan.DOCX', true],
    ['Plan.odt', false],
    ['Plan.txt', false],
  ])('%s keeps its original: %p', async (name, kept) => {
    const { files } = await sync({}, [item({ name, path: name })]);

    expect(files.binary.has(`${LIBRARY}/${name}`)).toBe(kept);
    expect(files.written.has(`${LIBRARY}/${name}.md`)).toBe(true);
  });

  it('moves with its note when the file moves', async () => {
    const { files, drive } = await sync(copied([WORD, NOTE]), [item({ path: 'Old/Plan 1.docx', name: 'Plan 1.docx' })]);

    expect(files.moves).toEqual([
      { from: WORD, to: `${ARCHIVE}/Plan.docx` },
      { from: NOTE, to: `${ARCHIVE}/Plan.docx.md` },
    ]);
    expect(drive?.items['w1']?.outputs).toEqual([`${LIBRARY}/Old/Plan 1.docx`, `${LIBRARY}/Old/Plan 1.docx.md`]);
  });

  it('is put aside with its note when the file is deleted', async () => {
    const { files, drive } = await sync(copied([WORD, NOTE]), [item({ kind: 'deleted' })]);

    expect(files.moves.map((move) => move.from)).toEqual([WORD, NOTE]);
    expect(drive?.items).toStrictEqual({});
  });

  it('that is refused leaves the note, is named, and comes with the next run', async () => {
    const first = await sync({}, [item()], () => ({ bytes: async () => REFUSAL }));
    const second = await sync({ [STATE]: first.files.written.get(STATE) ?? '', [NOTE]: first.files.written.get(NOTE) ?? '' }, []);

    expect(first.files.written.get(NOTE)).toContain('converted w1');
    expect(first.files.written.get(NOTE)).not.toContain('original:');
    expect(first.synced?.notes.failed).toEqual([{ path: 'Plan.docx', reason: 'the file could not be kept: transient: busy' }]);
    expect(first.drive?.retry['w1']).toMatchObject({ attempts: 1 });
    expect(second.drive?.items['w1']?.outputs).toEqual([WORD, NOTE]);
    expect(second.drive?.retry).toStrictEqual({});
  });

  it('that did not come before the run was stopped comes with the next run', async () => {
    let stopped = '';
    // The state as the disk holds it when the run is stopped during the download.
    await sync({}, [item()], (files) => ({
      bytes: async () => {
        stopped = files.written.get(STATE) ?? '';
        return REFUSAL;
      },
    }));

    const next = await sync({ [STATE]: stopped }, []);

    expect(next.drive?.items['w1']?.outputs).toEqual([WORD, NOTE]);
  });
});

describe('a copy of 0.3.0, which has the note of a Word file only', () => {
  it('an update downloads no Word file that did not change, also when it reads the whole library again', async () => {
    const quiet = await sync(copied([NOTE]), []);
    const listed = await sync(copied([NOTE]), [item()]);

    expect([...quiet.calls, ...listed.calls].filter((call) => call.startsWith('bytes:') || call.startsWith('markdown:'))).toStrictEqual([]);
    expect(listed.drive?.items['w1']?.outputs).toEqual([NOTE]);
  });

  it('a file that changes gets its original', async () => {
    const { drive } = await sync(copied([NOTE]), [item({ cTag: 'c2' })]);

    expect(drive?.items['w1']?.outputs).toEqual([WORD, NOTE]);
  });
});

describe('one download for the text and the original', () => {
  it('a reader that hands over the bytes of the text is not asked for them again', async () => {
    const arrived = new TextEncoder().encode('the file');
    const { files, calls } = await sync({}, [item()], () => ({
      markdown: async (_ref, options) => {
        options?.onBytes?.(arrived);
        return ok('the text');
      },
    }));

    expect(files.binary.get(WORD)).toEqual(arrived);
    expect(calls).not.toContain('bytes:w1');
  });

  it('a Word file on a mail is downloaded once', async () => {
    const attachment = { id: 'a1', name: 'Plan.docx', contentType: 'application/vnd.openxmlformats', size: 4096, isInline: false };
    const { files, reader } = await renderThread({ reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, attachments: { m1: [attachment] } } });

    expect(files.binary.get(`${ATTACHMENTS_STORE}/Plan.docx`)).toEqual(new TextEncoder().encode('bytes a1'));
    expect(reader.calls.filter((call) => call.startsWith('attachmentBytes'))).toHaveLength(1);
  });
});
