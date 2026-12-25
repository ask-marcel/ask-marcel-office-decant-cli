import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { refusingReads } from '../test-helpers/refusing-reads.ts';
import { withSteadyWrites } from './steady-files.ts';

const NOTE = 'kb/Calendar/2026-10-12/Offsite.md';

const note = (syncedAt: string, body: string): string => `---\nsubject: Offsite\nsynced_at: "${syncedAt}"\n---\n\n${body}\n`;

describe('writing only what changed', () => {
  // The note then keeps the time it last changed, and a run that found nothing new changes no file.
  it('a note whose text did not change is not written again, and one whose text changed is', async () => {
    const disk = createFilesFake({ texts: { [NOTE]: note('2026-10-12T08:00:00Z', 'Agenda.') } });
    const files = withSteadyWrites(disk);

    expect(await files.writeText(NOTE, note('2026-10-13T08:00:00Z', 'Agenda.'))).toEqual({ ok: true, value: undefined });
    expect(disk.writeLog).toHaveLength(0);
    expect(disk.written.get(NOTE)).toBe(note('2026-10-12T08:00:00Z', 'Agenda.'));

    await files.writeText(NOTE, note('2026-10-13T08:00:00Z', 'Agenda, and budget.'));

    expect(disk.written.get(NOTE)).toBe(note('2026-10-13T08:00:00Z', 'Agenda, and budget.'));

    await files.writeText('kb/Calendar/new.md', note('2026-10-13T08:00:00Z', 'New.'));

    expect(disk.writeLog).toEqual([NOTE, 'kb/Calendar/new.md']);
  });

  it('markdown that arrives with Windows line ends is written with line feeds, and any other file as given', async () => {
    const disk = createFilesFake();
    const files = withSteadyWrites(disk);

    await files.writeText('kb/Docs/notes.txt.md', 'one\r\ntwo\r\n');
    await files.writeText('kb/Mailbox/_meta/raw.txt', 'one\r\ntwo\r\n');

    expect(disk.written.get('kb/Docs/notes.txt.md')).toBe('one\ntwo\n');
    expect(disk.written.get('kb/Mailbox/_meta/raw.txt')).toBe('one\r\ntwo\r\n');
  });

  it('a state that did not change is not written again, and one that changed in any line is', async () => {
    const path = 'kb/Chats/.sync-state.json';
    const disk = createFilesFake({ texts: { [path]: '{"synced_at: ": 1}' } });
    const files = withSteadyWrites(disk);

    await files.writeText(path, '{"synced_at: ": 1}');
    expect(disk.writeLog).toHaveLength(0);
    await files.writeText(path, '{"synced_at: ": 2}');
    expect(disk.writeLog).toEqual([path]);
  });

  // A picture or an original fetched again holds the same bytes, and writing them again would change
  // nothing but the time on the file, which a copy of the knowledge base still takes as news.
  it('a file whose bytes did not change is not written again, and one whose bytes changed is', async () => {
    const disk = createFilesFake();
    const files = withSteadyWrites(disk);
    const picture = 'kb/Docs/Plan.docx.media/image-01.png';
    await files.writeBytes(picture, new Uint8Array([1, 2, 3]));
    const first = disk.binary.get(picture);

    await files.writeBytes(picture, new Uint8Array([1, 2, 3]));

    expect(disk.binary.get(picture)).toBe(first);

    await files.writeBytes(picture, new Uint8Array([1, 2, 4]));
    await files.writeBytes(picture, new Uint8Array([1, 2]));

    expect(disk.binary.get(picture)).toEqual(new Uint8Array([1, 2]));
  });
});

describe('a note that this run has read or written, when the disk does not give it at the next write', () => {
  const NOTE = 'kb/Mail/Offer.md';
  it('is not written over, since somebody can have written in it', async () => {
    for (const isRead of [true, false]) {
      const held = createFilesFake(isRead ? { texts: { [NOTE]: 'old' } } : {});
      let isClosed = false;
      const readText: FilesFake['readText'] = async (path) => (isClosed ? { ok: false, error: { kind: 'read-failed', path, message: 'held open' } } : held.readText(path));
      const files = withSteadyWrites({ ...held, readText });
      if (isRead) await files.readText(NOTE);
      else await files.writeText(NOTE, 'old');
      isClosed = true;
      expect(await files.writeText(NOTE, 'new')).toEqual({ ok: false, error: { kind: 'write-failed', path: NOTE, message: 'held open' } });
      expect(held.written.get(NOTE)).toBe('old');
    }
  });
});

describe('a state that the disk does not give', () => {
  const STATE = 'kb/Mail/.sync-state.json';
  it('is not known by a save that the disk refused', async () => {
    const held = createFilesFake();
    let isClosed = false;
    const refused = (path: string): Awaited<ReturnType<FilesFake['readText']>> => ({ ok: false, error: { kind: 'read-failed', path, message: 'held open' } });
    const files = withSteadyWrites({
      ...held,
      readText: async (path) => (isClosed ? refused(path) : held.readText(path)),
      writeText: async (path, text) => (isClosed ? held.writeText(path, text) : { ok: false, error: { kind: 'write-failed', path, message: 'full' } }),
    });
    expect((await files.writeText(STATE, 'one')).ok).toBe(false);
    isClosed = true;
    expect((await files.writeText(STATE, 'two')).ok).toBe(false);
    expect(held.written.has(STATE)).toBe(false);
  });

  it('is not written over when no read of this run gave it, and is saved again when this run knows it', async () => {
    const disk = createFilesFake({ texts: { [STATE]: 'old' } });
    const first = withSteadyWrites(refusingReads(disk, STATE, 1));
    expect((await first.readText(STATE)).ok).toBe(false);
    expect((await first.readText(STATE)).ok).toBe(true);
    expect(await first.writeText(STATE, 'new')).toEqual({ ok: false, error: { kind: 'write-failed', path: STATE, message: 'held open' } });
    expect(disk.written.get(STATE)).toBe('old');

    for (const isRead of [true, false]) {
      const held = createFilesFake(isRead ? { texts: { [STATE]: 'old' } } : {});
      let isClosed = false;
      const readText: FilesFake['readText'] = async (path) => (isClosed ? { ok: false, error: { kind: 'read-failed', path, message: 'held open' } } : held.readText(path));
      const files = withSteadyWrites({ ...held, readText });
      if (isRead) await files.readText(STATE);
      else await files.writeText(STATE, 'one');
      isClosed = true;
      expect(await files.writeText(STATE, 'two')).toEqual({ ok: true, value: undefined });
      expect(held.written.get(STATE)).toBe('two');
    }
  });
});
