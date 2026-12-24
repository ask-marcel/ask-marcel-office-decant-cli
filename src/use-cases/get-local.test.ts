import { describe, expect, it } from 'bun:test';
import type { Result } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLocalFilesFake } from '../test-helpers/local-files-fake.ts';
import type { LocalFilesSeed } from '../test-helpers/local-files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import type { Got } from './get-file.ts';
import { createGetLocal } from './get-local.ts';
import type { StepError } from './ports/step-error.ts';

const KB = '/work/kb';
const PLAN = '/home/files/Plan.docx';
const DECK = '/home/files/Deck.pptx';
const OTHER_PLAN = '/home/archive/Plan.docx';

const ON_DISK: LocalFilesSeed = {
  files: {
    [PLAN]: { size: 4096, modified: '2026-11-20T08:00:00Z' },
    [DECK]: { size: 4096, modified: '2026-11-20T08:00:00Z' },
    [OTHER_PLAN]: { size: 4096, modified: '2026-11-21T08:00:00Z' },
  },
  folders: ['/home/files'],
};

// The render of a deck needs OneDrive, which a file of the disk is not sent to.
const NO_RENDER = { kind: 'unrenderable', message: 'a PDF render needs an upload to OneDrive' } as const;

type Seeds = { readonly local?: LocalFilesSeed; readonly reader?: DriveReaderSeed };

const get = async (path: string, seeds: Seeds = {}, maxBytes = 50 * 1024 * 1024): Promise<{ got: Result<Got, StepError>; files: FilesFake; read: string[] }> => {
  const files = createFilesFake();
  const reader = createDriveReaderFake({ markdown: { local: '# Roadmap' }, failPdf: NO_RENDER, ...seeds.reader });
  const read: string[] = [];
  const getLocal = createGetLocal({
    local: createLocalFilesFake({ ...ON_DISK, ...seeds.local }),
    convertFor: (file) => {
      read.push(file);
      return createConvertFile({ reader, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake() });
    },
    kbRoot: KB,
  });
  return { got: await getLocal({ path, maxBytes }), files, read };
};

const pathOf = (got: Result<Got, StepError>): string => (got.ok ? got.value.path : '');

describe('getting one file of the disk by its path', () => {
  it('a file on the disk is converted under Picked/Local, its note named, with no path of the disk in the note', async () => {
    const { got, files, read } = await get(PLAN);
    const note = files.written.get(pathOf(got)) ?? '';

    expect(pathOf(got)).toMatch(/^\/work\/kb\/Picked\/Local\/Plan-[\da-f]{8}\.docx\.md$/);
    expect(read).toEqual([PLAN]);
    expect(note).toContain('# Roadmap');
    expect(note).toContain('source: local file');
    expect(note).toContain('site: Picked');
    expect(note).toContain('library: Local');
    expect(note).toContain('path: Plan.docx');
    expect(note).not.toContain('/home');
  });

  it('the same file got two times lands on the same path, and two files of one name in two folders on two paths', async () => {
    const first = await get(PLAN);
    const again = await get(PLAN);
    const other = await get(OTHER_PLAN);

    expect(pathOf(again.got)).toBe(pathOf(first.got));
    expect(pathOf(other.got)).not.toBe(pathOf(first.got));
    expect(pathOf(other.got)).toMatch(/\/Plan-[\da-f]{8}\.docx\.md$/);
  });

  it('a deck on the disk gives its text and the note that its slides were not rendered', async () => {
    const { got, files } = await get(DECK);

    expect(files.written.get(pathOf(got))).toContain('could not be rendered');
    expect(files.written.get(pathOf(got))).toContain('# Roadmap');
    expect([...files.binary.keys()].some((path) => path.endsWith('.pdf'))).toBe(false);
  });

  it('a path inside the export folder is refused, and nothing is written', async () => {
    const { got, files, read } = await get('/work/kb/Picked/Local/Plan-1a2b3c4d5e.docx.md');

    expect(got).toEqual({ ok: false, error: { step: 'readFile', cause: 'inside-export-folder', message: 'this file is inside the export folder: give a file outside it' } });
    expect(files.written.size).toBe(0);
    expect(read).toHaveLength(0);
  });

  it('a folder is refused, and nothing is written', async () => {
    const { got, files } = await get('/home/files');

    expect(got).toEqual({ ok: false, error: { step: 'readFile', cause: 'folder', message: 'this path is a folder: give the path of one file' } });
    expect(files.written.size).toBe(0);
  });

  it('no file at the path fails, saying so', async () => {
    const { got } = await get('/home/files/Absent.docx');

    expect(got).toEqual({ ok: false, error: { step: 'readFile', cause: 'not-found', message: 'no file is at this path' } });
  });

  it('a path the disk will not tell about fails at readFile with what the disk said', async () => {
    const { got } = await get(PLAN, { local: { failWith: { kind: 'read-failed', message: 'EACCES: permission denied' } } });

    expect(got).toEqual({ ok: false, error: { step: 'readFile', cause: 'read-failed', message: 'EACCES: permission denied' } });
  });

  it('a file larger than the limit is not converted, and the answer says why', async () => {
    const { got, files } = await get(PLAN, {}, 1024);

    expect(got.ok === false && got.error).toMatchObject({ step: 'convert', cause: 'too-large' });
    expect(files.written.size).toBe(0);
  });

  it('a stopped conversion says why in the words of a sync report', async () => {
    const { got } = await get(PLAN, { reader: { failMarkdown: { kind: 'permanent', message: 'the conversion took longer than 1 s and was stopped' } } });

    expect(got).toEqual({ ok: false, error: { step: 'convert', cause: 'failed', message: 'the conversion took longer than 1 s and was stopped' } });
  });
});

describe('getting one file of the disk whose pictures cannot be read', () => {
  it('names the note and says so', async () => {
    const book = '/home/files/Budget.xlsx';
    const { got } = await get(book, {
      local: { files: { [book]: { size: 10, modified: '2026-11-20T08:00:00Z' } } },
      reader: { failImages: { kind: 'permanent', message: 'no media' } },
    });

    expect(got.ok && got.value.lost).toBe('the pictures could not be read: permanent: no media');
  });
});
