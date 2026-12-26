import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createOldCopies } from './old-copies.ts';
import type { OldCopies } from './old-copies.ts';
import type { Files } from './ports/files.ts';
import { createRepairs } from './repairs.ts';

const NOTE = 'kb/Mailbox/threads/t1/a.md';
const COPY = 'kb/_archive/2026-09-10/Mailbox/threads/t1/a.md';

const windows = Uint8Array.from([...new TextEncoder().encode('caf'), 0xe9, ...new TextEncoder().encode(' mine\n')]);
const asRead = new TextDecoder().decode(windows);

// A disk that gives the text of these bytes, as Bun does.
const holding = (bytes: Uint8Array): FilesFake => {
  const disk = createFilesFake({ texts: { [NOTE]: new TextDecoder().decode(bytes) } });
  disk.binary.set(NOTE, bytes);
  return disk;
};
const copyOn = (files: Files): OldCopies => createOldCopies({ files, clock: createClockFake('2026-09-10T10:00:00Z'), kbRoot: 'kb', repairs: createRepairs() });

describe('the copy of an old note', () => {
  it('is the same byte for byte when an old editor saved it in another character set, and is made one time', async () => {
    const disk = holding(windows);

    expect(await copyOn(disk)(NOTE, asRead)).toEqual({ ok: true, value: { copy: COPY, isNew: true } });
    expect(disk.binary.get(COPY)).toEqual(windows);
    expect(await copyOn(disk)(NOTE, asRead)).toEqual({ ok: true, value: { copy: COPY, isNew: false } });
  });

  it('is not made when the disk does not give these bytes', async () => {
    const disk = holding(windows);
    const closed: Files = { ...disk, readBytes: async (path) => ({ ok: false, error: { kind: 'read-failed', path, message: 'held open' } }) };

    expect(await copyOn(closed)(NOTE, asRead)).toEqual({ ok: false, error: { kind: 'read-failed', path: NOTE, message: 'held open' } });
    expect(disk.binary.has(COPY)).toBe(false);
  });

  it('is made of the text when that sign is a sign of the note itself', async () => {
    const disk = holding(new TextEncoder().encode('caf\uFFFD\n'));
    await copyOn(disk)(NOTE, 'caf\uFFFD\n');

    expect(disk.written.get(COPY)).toBe('caf\uFFFD\n');
  });

  it('is made of the text when another note took its place already, or none is there', async () => {
    const [other, gone] = [holding(new TextEncoder().encode('new\n')), createFilesFake()];
    await copyOn(other)(NOTE, asRead);
    await copyOn(gone)(NOTE, asRead);

    expect([other.written.get(COPY), gone.written.get(COPY)]).toEqual([asRead, asRead]);
  });
});
