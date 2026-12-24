import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import type { ConvertOutcome, ConvertReader } from './convert-file.ts';

// A sheet of more than 50,000 cells is not in its note: the note says so, the report names it, and the file
// it came from is beside the note.
const LARGE = '_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._';
const BESIDE = LARGE.replace('the file itself', 'the file beside this note');
const DIR = 'kb/Espace Contoso/Documents';

const itemOf = (name: string): DriveItem => ({
  id: '01ABC',
  name,
  kind: 'file',
  size: 4096,
  path: name,
  lastModified: '2026-05-12T09:31:00Z',
  cTag: 'c1',
  webUrl: `https://tenant.sharepoint.com/sites/X/${name}`,
  modifiedBy: 'Jane Doe',
});

const convert = async (name: string, seed: DriveReaderSeed, over: Partial<ConvertReader> = {}): Promise<{ readonly outcome: ConvertOutcome; readonly files: FilesFake }> => {
  const files = createFilesFake();
  const reader = { ...createDriveReaderFake(seed), ...over };
  const converting = createConvertFile({ reader, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake() });
  const outcome = await converting({ item: itemOf(name), driveId: 'b!one', libraryRoot: DIR, site: 'Espace Contoso', library: 'Documents', maxBytes: 50 * 1024 * 1024 });
  return { outcome, files };
};

const PART = 'Content-Type: application/octet-stream; name="Seats.csv"\r\nContent-Disposition: attachment; filename="Seats.csv"\r\nContent-Transfer-Encoding: base64\r\n\r\nQUJD';
const EML = `Subject: Seats\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n--B\r\nContent-Type: text/plain\r\n\r\nHere.\r\n--B\r\n${PART}\r\n--B--`;

describe('a sheet too large for a note, in a library', () => {
  it('of a CSV keeps the CSV beside the note, which leads to it', async () => {
    const { outcome, files } = await convert('Seats.csv', { markdown: { '01ABC': LARGE } });

    expect(outcome).toEqual({ kind: 'converted', outputs: [`${DIR}/Seats.csv`, `${DIR}/Seats.csv.md`], tooLarge: ['the table (about 60,006 cells)'] });
    expect(files.binary.has(`${DIR}/Seats.csv`)).toBe(true);
    expect(files.written.get(`${DIR}/Seats.csv.md`)).toContain('original: ./Seats.csv');
    expect(files.written.get(`${DIR}/Seats.csv.md`)).toContain(BESIDE);
  });

  it('of a CSV that can be read whole leaves the note alone, as before', async () => {
    const { outcome, files } = await convert('Seats.csv', { markdown: { '01ABC': '| Seat |' } });

    expect(outcome).toEqual({ kind: 'converted', outputs: [`${DIR}/Seats.csv.md`] });
    expect(files.binary.size).toBe(0);
  });

  it('of a CSV that Microsoft refuses the second time says where the table is, and asks again', async () => {
    const refused = { bytes: async (): ReturnType<ConvertReader['bytes']> => ({ ok: false, error: { kind: 'transient', message: 'Graph is busy' } }) as const };
    const { outcome, files } = await convert('Seats.csv', { markdown: { '01ABC': LARGE } }, refused);

    expect(outcome).toMatchObject({ kind: 'converted', outputs: [`${DIR}/Seats.csv.md`], lost: 'the file could not be kept: transient: Graph is busy' });
    expect(files.written.get(`${DIR}/Seats.csv.md`)).toContain(LARGE);
    expect(files.written.get(`${DIR}/Seats.csv.md`)).not.toContain('original:');
  });

  it('of a workbook is named by its sheet, and the other sheets are in the note', async () => {
    const { outcome, files } = await convert('Seats.xlsx', { markdown: { '01ABC': `## Plan\n\n| A |\n\n## Rows\n\n${LARGE}` } });

    expect(outcome).toMatchObject({ kind: 'converted', tooLarge: ['the sheet Rows (about 60,006 cells)'] });
    expect(files.written.get(`${DIR}/Seats.xlsx.md`)).toContain(`| A |\n\n## Rows\n\n${BESIDE}`);
  });

  it('of a file in a zip is named by the file, and its note leads to no file beside it', async () => {
    const { outcome, files } = await convert('Seats.zip', {
      archiveEntries: [
        { path: 'Seats.csv', text: LARGE },
        { path: 'Logo.png', note: 'a picture' },
      ],
    });

    expect(outcome).toMatchObject({ kind: 'converted', tooLarge: ['Seats.csv: the table (about 60,006 cells)'] });
    expect(files.written.get(`${DIR}/Seats.zip/Seats.csv.md`)).toContain(LARGE);
  });

  it('of a file that a saved mail carried is named by the file, which is beside its note', async () => {
    const localMarkdown = async (): Promise<Result<string, never>> => ok(LARGE);
    const { outcome, files } = await convert('Seats.eml', { bytes: { '01ABC': new TextEncoder().encode(EML) } }, { localMarkdown });

    expect(outcome).toMatchObject({ kind: 'converted', tooLarge: ['Seats.csv: the table (about 60,006 cells)'] });
    expect(files.written.get(`${DIR}/Seats.eml/Seats.csv.md`)).toContain(BESIDE);
  });
});
