import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import type { DriveItem } from '../domain/drive-item.ts';
import { emptyMailboxState, serializeMailboxState, withOwnAddresses } from '../domain/mail-state.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { serializeSiteState } from '../domain/site-state.ts';
import type { ManifestEntry } from '../domain/worklist.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderFake, DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import type { StepError } from './ports/step-error.ts';
import { createSyncSite } from './sync-site.ts';
import type { SourceRun } from './sync-site.ts';

const site = { id: 'contoso,1,2', name: 'Espace Contoso', webUrl: 'https://tenant.sharepoint.com/sites/X' };
const STATE_PATH = 'kb/SharePoint sites/Espace Contoso/.sync-state.json';
const LIBRARY = 'SharePoint sites/Espace Contoso/Documents';
const NOTE = `${LIBRARY}/Projets/Contrat.docx.md`;

const item = (over: Partial<DriveItem> = {}): DriveItem => ({
  id: '01ABC',
  name: 'Contrat.docx',
  kind: 'file',
  size: 4096,
  path: 'Projets/Contrat.docx',
  lastModified: '2026-07-23T08:15:00Z',
  cTag: 'c2',
  webUrl: 'https://tenant.sharepoint.com/sites/X/Contrat.docx',
  ...over,
});

const RECORDED: ManifestEntry = { path: 'Projets/Contrat.docx', cTag: 'c1', outputs: [`kb/${NOTE}`], modified: '2026-07-20T10:00:00Z' };

// The library as the run before left it: one file, its note on disk.
const known = (entry: ManifestEntry = RECORDED, options: { readonly note?: string; readonly idsStamped?: boolean } = {}): Readonly<Record<string, string>> => ({
  [STATE_PATH]: serializeSiteState({
    version: 1,
    source: { kind: 'site', ...site },
    lastRun: '2026-07-22T09:00:00Z',
    drives: {
      'b!one': { name: 'Documents', deltaLink: 'cursor-1', pending: [], items: { '01ABC': entry }, retry: {}, ...(options.idsStamped === true ? { idsStamped: true } : {}) },
    },
  }),
  ...Object.fromEntries(entry.outputs.map((output) => [output, options.note ?? 'the contract'])),
});

// The rows the site hands over, and the state file as it stood at each hand-over.
type Recorder = { readonly rows: Change[]; readonly stateAtRecord: Array<string | undefined>; readonly record: RecordChanges };

const recorder = (files: FilesFake, refused?: StepError): Recorder => {
  const rows: Change[] = [];
  const stateAtRecord: Array<string | undefined> = [];
  return {
    rows,
    stateAtRecord,
    record: async (changes) => {
      stateAtRecord.push(files.written.get(STATE_PATH));
      if (refused !== undefined) return err(refused);
      rows.push(...changes);
      return ok(undefined);
    },
  };
};

type Run = { readonly files: FilesFake; readonly seen: Recorder; readonly result: Result<SourceRun, StepError>; readonly reader: DriveReaderFake };

const sync = async (
  texts: Readonly<Record<string, string>>,
  reader: DriveReaderSeed,
  options: { readonly dryRun?: boolean; readonly refused?: StepError; readonly failWrites?: string } = {}
): Promise<Run> => {
  const files = createFilesFake({ texts, failWritesMatching: options.failWrites });
  const seen = recorder(files, options.refused);
  const drive = createDriveReaderFake(reader);
  const clock = createClockFake();
  const convertFile = createConvertFile({ reader: drive, files, clock, logger: createLoggerFake(), progress: createProgressFake() });
  const result = await createSyncSite({ reader: drive, files, convertFile, clock, logger: createLoggerFake(), progress: createProgressFake(), kbRoot: 'kb', timezone: 'UTC' })({
    site,
    drives: [{ id: 'b!one', name: 'Documents' }],
    maxBytes: 50 * 1024 * 1024,
    concurrency: 1,
    dryRun: options.dryRun ?? false,
    recordChanges: seen.record,
  });
  return { files, seen, result, reader: drive };
};

const swept = (items: ReadonlyArray<DriveItem>, failItems?: DriveReaderSeed['failItems']): DriveReaderSeed => ({
  pages: [{ items, skipped: 0, deltaLink: 'cursor-2' }],
  failItems,
});

const COMMON = { sourceKind: 'site', source: 'Espace Contoso', key: '01ABC', who: 'unknown' } as const;

describe('the rows of the files of a library', () => {
  it('a file new in the library gives an added row with its note and the time of the change', async () => {
    const { seen } = await sync({}, swept([item()]));

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'added', what: [], when: '2026-07-23T08:15:00Z', path: NOTE }]);
  });

  it('an edit gives an updated row for its content, with no move of the note', async () => {
    const { seen } = await sync(known(), swept([item()]));

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'updated', what: ['content'], when: '2026-07-23T08:15:00Z', path: NOTE, archivePath: `_archive/2026-07-23/${NOTE}` }]);
  });

  it('a rename with the same content gives a moved row from the note before', async () => {
    const renamed = item({ cTag: 'c1', name: 'Contrat signe.docx', path: 'Archive/Contrat signe.docx' });

    const { seen } = await sync(known(), swept([renamed]));

    expect(seen.rows).toEqual([
      {
        ...COMMON,
        kind: 'moved',
        what: [],
        when: '2026-07-23T08:15:00Z',
        path: `${LIBRARY}/Archive/Contrat signe.docx.md`,
        previousPath: NOTE,
        archivePath: `_archive/2026-07-23/${NOTE}`,
      },
    ]);
  });

  it('an edit and a move to another folder give one updated row with the note before', async () => {
    const { seen } = await sync(known(), swept([item({ path: 'Archive/Contrat.docx' })]));

    expect(seen.rows).toMatchObject([{ kind: 'updated', what: ['content'], path: `${LIBRARY}/Archive/Contrat.docx.md`, previousPath: NOTE }]);
  });

  it('a file deleted in the library gives a removed row with the place of its note in the archive', async () => {
    const { seen } = await sync(known(), swept([item({ kind: 'deleted', name: '', path: '', lastModified: '', cTag: '' })]));

    expect(seen.rows).toEqual([{ ...COMMON, kind: 'removed', what: [], path: NOTE, archivePath: `_archive/2026-07-23/${NOTE}` }]);
  });

  it('a file left out for its kind, which has no note, gives no row', async () => {
    const { seen } = await sync({}, swept([item({ name: 'Demo.mp4', path: 'Films/Demo.mp4' })]));

    expect(seen.rows).toHaveLength(0);
  });

  it('a file that could not be converted gives no row', async () => {
    const { seen } = await sync(known(), swept([item()], { '01ABC': { kind: 'permanent', status: 423, message: 'file is locked' } }));

    expect(seen.rows).toHaveLength(0);
  });

  it('a dry run gives no row', async () => {
    const { seen } = await sync(known(), swept([item()]), { dryRun: true });

    expect(seen.rows).toHaveLength(0);
  });

  it('the row of a file is recorded before the state that holds its new version', async () => {
    const { seen } = await sync(known(), swept([item()]));

    expect(JSON.parse(seen.stateAtRecord[0] ?? '{}').drives['b!one'].items['01ABC'].cTag).toBe('c1');
  });

  it('a row that cannot be recorded stops the site before the state holds the new version', async () => {
    const refused = { step: 'recordChanges', cause: 'write-failed', message: 'disk full' };

    const { files, result } = await sync(known(), swept([item()]), { refused });

    expect(result).toEqual({ ok: false, error: refused });
    expect(JSON.parse(files.written.get(STATE_PATH) ?? '{}').drives['b!one'].items['01ABC'].cTag).toBe('c1');
  });
});

// The addresses the mailbox sync kept for the signed-in user.
const MAILBOX = { 'kb/Mailbox/.sync-state.json': serializeMailboxState(withOwnAddresses(emptyMailboxState(), ['Ana.Silva@example.com', 'ana@example.org'])) };

describe('who made the change to a file', () => {
  it('an edit by one of my addresses, in any letter case, is mine', async () => {
    const { seen } = await sync({ ...known(), ...MAILBOX }, swept([item({ modifiedByAddress: 'ana.silva@EXAMPLE.com' })]));

    expect(seen.rows).toMatchObject([{ kind: 'updated', who: 'me' }]);
  });

  it('a new file from a different address is from an other person', async () => {
    const { seen } = await sync(MAILBOX, swept([item({ modifiedByAddress: 'bo.chen@example.com' })]));

    expect(seen.rows).toMatchObject([{ kind: 'added', who: 'other' }]);
  });

  it('an edit is from an unknown person when the mailbox kept no address', async () => {
    const { seen } = await sync(known(), swept([item({ modifiedByAddress: 'ana.silva@example.com' })]));

    expect(seen.rows).toMatchObject([{ kind: 'updated', who: 'unknown' }]);
  });

  it('an edit is from an unknown person when Graph gave no address of the modifier', async () => {
    const { seen } = await sync({ ...known(), ...MAILBOX }, swept([item()]));

    expect(seen.rows).toMatchObject([{ kind: 'updated', who: 'unknown' }]);
  });

  // A new name of a folder above the file moves the file and does not change its modifier.
  it('a move is from an unknown person, whoever changed the file last', async () => {
    const renamed = item({ cTag: 'c1', path: 'Archive/Contrat.docx', modifiedByAddress: 'ana.silva@example.com' });

    const { seen } = await sync({ ...known(), ...MAILBOX }, swept([renamed]));

    expect(seen.rows).toMatchObject([{ kind: 'moved', who: 'unknown' }]);
  });
});

// The note of a file as a version before the ids wrote it.
const OLD_NOTE = ['---', 'source: https://tenant.sharepoint.com/sites/X/Contrat.docx?web=1', 'path: Projets/Contrat.docx', '---', '', 'the contract', ''].join('\n');

describe('the first run after the ids', () => {
  it('a note written before the ids gets them from the record, with no download and no row', async () => {
    const { files, seen, reader } = await sync(known(RECORDED, { note: OLD_NOTE }), swept([]));

    expect(files.written.get(`kb/${NOTE}`)).toContain('path: Projets/Contrat.docx\nitem_id: "01ABC"\ndrive_id: b!one\n---\n\nthe contract\n');
    expect(reader.calls.filter((call) => !call.startsWith('delta'))).toEqual(['members:contoso,1,2']);
    expect(seen.rows).toHaveLength(0);
  });

  it('the library adds the ids one time only', async () => {
    const { files } = await sync(known(RECORDED, { note: OLD_NOTE, idsStamped: true }), swept([]));

    expect(files.written.get(`kb/${NOTE}`)).toBe(OLD_NOTE);
  });

  it('a note with no stamp that ask-marcel-office-sync can read stays as it is', async () => {
    const { files, result } = await sync(known(RECORDED, { note: 'the contract' }), swept([]));

    expect(files.written.get(`kb/${NOTE}`)).toBe('the contract');
    expect(result.ok && result.value.summary.failed).toBe(0);
  });

  it('a note that cannot be written is named as failed, and the next run tries again', async () => {
    const { files, result } = await sync(known(RECORDED, { note: OLD_NOTE }), swept([]), { failWrites: 'Contrat.docx.md' });

    expect(result.ok && result.value.notes.failed).toEqual([{ path: 'Projets/Contrat.docx', reason: `its note did not get its ids: cannot write kb/${NOTE}` }]);
    expect(JSON.parse(files.written.get(STATE_PATH) ?? '{}').drives['b!one'].idsStamped).toBeUndefined();
  });

  it('a dry run adds no id', async () => {
    const { files } = await sync(known(RECORDED, { note: OLD_NOTE }), swept([]), { dryRun: true });

    expect(files.written.get(`kb/${NOTE}`)).toBe(OLD_NOTE);
  });
});
