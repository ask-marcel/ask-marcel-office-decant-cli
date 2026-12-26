import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createNoteTexts } from './note-texts.ts';
import { createOldCopies } from './old-copies.ts';
import { placeImages } from './place-images.ts';
import type { Files } from './ports/files.ts';
import { createRepairs } from './repairs.ts';
import { withSteadyWrites } from './steady-files.ts';
import { createWordGuard } from './word-guard.ts';

const DOCS = 'kb/SharePoint sites/Papers/Docs';
const PLAN = `${DOCS}/Plan.docx`;
const asideOf = (path: string, day = '2026-09-10'): string => path.replace('kb/', `kb/_archive/${day}/`);
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

type Run = { readonly files: Files; readonly end: () => Promise<void> };

const runOver = (disk: Files): Run => {
  const [clock, repairs] = [createClockFake('2026-09-10T10:00:00Z'), createRepairs()];
  const texts = createNoteTexts({ files: disk, kbRoot: 'kb', logger: createLoggerFake(), now: () => 0 });
  const words = createWordGuard({ texts, copyOf: createOldCopies({ files: disk, clock, kbRoot: 'kb', repairs }), kbRoot: 'kb' });
  return { files: withSteadyWrites(disk, { clock, kbRoot: 'kb', repairs, words }), end: texts.save };
};

const recordOf = (disk: FilesFake): unknown => JSON.parse(disk.written.get('kb/SharePoint sites/Papers/.note-texts.json') ?? '{}').texts;
const codeOf = (text: string): string => new Bun.CryptoHasher('sha256').update(text).digest('hex').slice(0, 32);

const aside = (disk: FilesFake): ReadonlyArray<string> => [...disk.written.keys(), ...disk.binary.keys()].filter((path) => path.includes('/_archive/'));

describe('a file that is no note and that somebody changed', () => {
  // A table that Excel saves as UTF-8 starts with three bytes that a text does not show, and its line ends are its own.
  it.each([
    ['a table of Excel', `${DOCS}/Seats.csv`, new Uint8Array([0xef, 0xbb, 0xbf, 0x41, 0x3b, 0x42, 0x0d, 0x0a])],
    ['bytes that are no text', `${DOCS}/Photo.png`, new Uint8Array([0x89, 0x50, 0xff, 0x00])],
    ['a name that starts with a dot', `${DOCS}/.plan.docx`, bytes('mine')],
  ])('has a copy with the exact same bytes: %s', async (_, path, mine) => {
    const disk = createFilesFake();
    const { files } = runOver(disk);
    await files.writeBytes(path, bytes('one'));
    disk.binary.set(path, mine);
    expect((await files.writeBytes(path, bytes('two'))).ok).toBe(true);

    expect(disk.binary.get(asideOf(path))).toEqual(mine);
    expect(aside(disk)).toEqual([asideOf(path)]);
    expect(disk.binary.get(path)).toEqual(bytes('two'));
  });

  it('has another copy when the one that is there differs only by the bytes that a text does not show', async () => {
    const path = `${DOCS}/Seats.csv`;
    const disk = createFilesFake();
    disk.binary.set(asideOf(path), bytes('A;B\n'));
    disk.binary.set(path, new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('A;B\n')]));
    await runOver(disk).files.writeBytes(path, bytes('two'));

    expect(disk.binary.get(asideOf(path, '2026-09-10-2'))).toEqual(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('A;B\n')]));
  });

  it.each([
    ['the byte order mark', bytes('A;B\n'), new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('A;B\n')])],
    ['the line ends', bytes('A;B\n'), bytes('A;B\r\n')],
    ['a byte that a text does not show', new Uint8Array([0x50, 0xfe]), new Uint8Array([0x50, 0xff])],
  ])('is not taken for the one of this tool when it differs only by %s', async (_, own, mine) => {
    const path = `${DOCS}/Seats.csv`;
    const disk = createFilesFake();
    const { files } = runOver(disk);
    await files.writeBytes(path, own);
    disk.binary.set(path, mine);
    await files.writeBytes(path, bytes('two'));

    expect(disk.binary.get(asideOf(path))).toEqual(mine);
  });

  it('is judged and copied by one read, so what somebody saves in between is not taken for what was judged', async () => {
    const disk = createFilesFake();
    disk.binary.set(PLAN, bytes('mine'));
    let reads = 0;
    const readBytes: Files['readBytes'] = async (path) => {
      const held = await disk.readBytes(path);
      if (path === PLAN) reads += 1;
      return held;
    };
    await runOver({ ...disk, readBytes }).files.writeBytes(PLAN, bytes('two'));

    expect(reads).toBe(1);
    expect(disk.binary.get(asideOf(PLAN))).toEqual(bytes('mine'));
  });

  it('stays when the disk does not give it, or takes no copy of it', async () => {
    for (const isRead of [true, false]) {
      const disk = createFilesFake();
      disk.binary.set(PLAN, bytes('mine'));
      const refused = { ok: false, error: { kind: 'read-failed', path: PLAN, message: 'the disk is full' } } as const;
      const { files } = runOver({
        ...disk,
        readBytes: async (path) => (isRead || path !== PLAN ? disk.readBytes(path) : refused),
        writeBytes: async (path, held) => (path.includes('/_archive/') ? { ...refused, error: { ...refused.error, kind: 'write-failed' } } : disk.writeBytes(path, held)),
      });

      expect(await files.writeBytes(PLAN, bytes('two'))).toMatchObject({ ok: false, error: { kind: 'write-failed', message: 'the disk is full' } });
      expect(disk.binary.get(PLAN)).toEqual(bytes('mine'));
      expect(aside(disk)).toStrictEqual([]);
    }
  });

  it('has its copy also when a picture that was taken out of it is in the folder of its pictures', async () => {
    const disk = createFilesFake();
    const { files } = runOver(disk);
    await files.writeBytes(PLAN, bytes('one'));
    disk.binary.set(PLAN, bytes('one with my picture'));
    await placeImages({ files }, DOCS, 'Plan.docx', [{ path: 'word/media/image1.png', bytes: bytes('my picture') }]);
    await files.writeBytes(PLAN, bytes('two'));

    expect(aside(disk)).toEqual([asideOf(PLAN)]);
    expect(disk.binary.get(asideOf(PLAN))).toEqual(bytes('one with my picture'));
  });
});

describe('a file that is no note and that nobody changed', () => {
  it('has no copy, in the same run and in a next one, once it is known, and one that is there already is not written again', async () => {
    const disk = createFilesFake();
    disk.binary.set(PLAN, bytes('one'));
    let writes = 0;
    const writeBytes: Files['writeBytes'] = async (path, held) => {
      writes += 1;
      return disk.writeBytes(path, held);
    };
    const first = runOver({ ...disk, writeBytes });
    await first.files.writeBytes(PLAN, bytes('one'));
    expect(writes).toBe(0);
    await first.end();
    const second = runOver({ ...disk, writeBytes });
    for (const text of ['two', 'three']) await second.files.writeBytes(PLAN, bytes(text));

    expect(writes).toBe(2);
    expect(aside(disk)).toStrictEqual([]);
  });

  it('is not known by a write that was refused', async () => {
    const disk = createFilesFake({ failByteWritesMatching: 'Plan.docx' });
    const run = runOver(disk);
    expect((await run.files.writeBytes(PLAN, bytes('one'))).ok).toBe(false);
    // The run saves its record, with another file in it.
    await run.files.writeBytes(`${DOCS}/Photo.png`, bytes('one'));
    await run.end();
    expect(recordOf(disk)).toEqual({ 'Docs/Photo.png': codeOf('one') });
    const other = createFilesFake({ texts: Object.fromEntries(disk.written) });
    other.binary.set(PLAN, bytes('one'));
    await runOver(other).files.writeBytes(PLAN, bytes('two'));

    expect(aside(other)).toEqual([asideOf(PLAN)]);
  });
});

it('a file in the archive or outside the knowledge base goes to the disk with no copy of the one before', async () => {
  for (const path of ['kb/_archive/2026-09-01/Chats/Plan.docx', 'elsewhere/Plan.docx', 'kb-old/Plan.docx']) {
    const disk = createFilesFake();
    disk.binary.set(path, bytes('mine'));
    const { files, end } = runOver(disk);
    expect((await files.writeBytes(path, bytes('two'))).ok).toBe(true);
    await end();

    expect(disk.binary.get(path)).toEqual(bytes('two'));
    expect([...disk.written.keys(), ...disk.binary.keys()]).toEqual([path]);
  }
});

it.each(['.sync-state.json', '.sync-cursor.json', '.sync-settings.json', '.sync-aside.json', '.sync.lock', '.chosen-sources.json', '.note-texts.json'])(
  'a file in which this tool writes down its own work has no copy: %s',
  async (name) => {
    const path = `kb/Mailbox/${name}`;
    const disk = createFilesFake();
    disk.binary.set(path, bytes('one'));
    const { files, end } = runOver(disk);
    expect((await files.writeBytes(path, bytes('two'))).ok).toBe(true);
    await end();

    expect(disk.binary.get(path)).toEqual(bytes('two'));
    expect([...disk.written.keys(), ...disk.binary.keys()]).toEqual([path]);
  }
);
