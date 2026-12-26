import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { err, ok } from '../domain/result.ts';
import { createNoteTexts } from './note-texts.ts';
import { createOldCopies } from './old-copies.ts';
import type { Files } from './ports/files.ts';
import { createRepairs } from './repairs.ts';
import { withSteadyWrites } from './steady-files.ts';
import { createWordGuard } from './word-guard.ts';
import { writeParts } from './write-parts.ts';

// A saved mail can carry a file whose own name ends in `.md`. It is written as the bytes that came, beside the other notes,
// and a person can write in it as in each of them.
const FOLDER = 'kb/Mailbox/threads/t1/attachments/m1/Saved.eml';
const PART = `${FOLDER}/Notes.md`;
const COPY = PART.replace('kb/', 'kb/_archive/2026-09-10/');
const STAMP = { source: 'contoso', site: '', library: '', path: 'Saved.eml', lastModified: '', cTag: '', webUrl: '', syncedAt: '2026-09-10T10:00:00Z' };

// One file on the disk, whether it is read or written as a text or as bytes.
const oneDisk = (texts: Readonly<Record<string, string>>, isRefused: (path: string) => boolean): { readonly disk: FilesFake; readonly files: Files } => {
  const disk = createFilesFake({ texts });
  const writeText: Files['writeText'] = async (path, text) => (isRefused(path) ? err({ kind: 'write-failed', path, message: 'the disk is full' }) : disk.writeText(path, text));
  const readBytes: Files['readBytes'] = async (path) => {
    const held = await disk.readText(path);
    return held.ok ? ok(new TextEncoder().encode(held.value)) : held;
  };
  return { disk, files: { ...disk, writeText, readBytes, writeBytes: async (path, bytes) => writeText(path, new TextDecoder().decode(bytes)) } };
};

const writeMail = async (disk: Files, text: string): ReturnType<typeof writeParts> => {
  const [clock, repairs] = [createClockFake('2026-09-10T10:00:00Z'), createRepairs()];
  const texts = createNoteTexts({ files: disk, kbRoot: 'kb', logger: createLoggerFake(), now: () => 0 });
  const words = createWordGuard({ texts, copyOf: createOldCopies({ files: disk, clock, kbRoot: 'kb', repairs }), kbRoot: 'kb' });
  const files = withSteadyWrites(disk, { clock, kbRoot: 'kb', repairs, words });
  const refusal = err({ kind: 'unsupported', message: 'no text' } as const);
  const reader = { localMarkdown: async () => refusal, localArchive: async () => refusal };
  const parts = [{ name: 'Notes.md', contentType: 'text/markdown', bytes: new TextEncoder().encode(text) }];
  const done = await writeParts({ files, reader }, { mail: { text: 'Hello.', parts }, text: 'Hello.', folder: FOLDER, stamp: STAMP });
  await texts.save();
  return done;
};

const copies = (disk: FilesFake): ReadonlyArray<string> => [...disk.written.keys()].filter((path) => path.includes('/_archive/'));

describe('a file of a saved mail whose own name ends in .md', () => {
  it('is copied with the words of a person before new bytes take its place, and not when nobody wrote in it', async () => {
    for (const own of ['', '\nMy own words.\n']) {
      const { disk, files } = oneDisk({}, () => false);
      expect((await writeMail(files, 'One.\n')).ok).toBe(true);
      disk.written.set(PART, `One.\n${own}`);
      expect((await writeMail(files, 'Two.\n')).ok).toBe(true);

      expect(disk.written.get(PART)).toBe('Two.\n');
      expect(copies(disk).map((path) => [path, disk.written.get(path)])).toEqual(own === '' ? [] : [[COPY, `One.\n${own}`]]);
    }
  });

  it('stays as it is when the disk takes no copy of it, and the write is refused', async () => {
    const { disk, files } = oneDisk({ [PART]: 'One.\n\nMy own words.\n' }, (path) => path.includes('/_archive/'));

    expect(await writeMail(files, 'Two.\n')).toMatchObject({ ok: false, error: { kind: 'write-failed', message: 'the disk is full' } });
    expect(disk.written.get(PART)).toBe('One.\n\nMy own words.\n');
    expect(copies(disk)).toStrictEqual([]);
  });
});
