import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createOldCopies } from './old-copies.ts';
import type { OldCopies, OldCopiesDeps } from './old-copies.ts';
import type { Files } from './ports/files.ts';

const NOTE = 'kb/Mailbox/threads/t1/a.md';
const copyIn = (folder: string): string => `kb/_archive/${folder}/Mailbox/threads/t1/a.md`;

type Stays = OldCopiesDeps['repairs']['staysInArchive'];

const copyOn = (files: Files, staysInArchive: Stays = async () => true): OldCopies =>
  createOldCopies({ files, clock: createClockFake('2026-09-10T10:00:00Z'), kbRoot: 'kb', repairs: { staysInArchive } });

const archive = (...folders: ReadonlyArray<string>): FilesFakeSeed['directories'] => ({ 'kb/_archive': folders });

describe('an equal copy that is under the archive', () => {
  it('stands for a new one when it is of today, whatever the prune at the end of the run deletes', async () => {
    const disk = createFilesFake({ texts: { [copyIn('2026-09-10')]: 'mine\n' }, directories: archive('2026-09-10') });

    expect(await copyOn(disk, async () => false)(NOTE, 'mine\n')).toEqual({ ok: true, value: { copy: copyIn('2026-09-10'), isNew: false } });
  });

  it('stands for a new one on an older day only when it stays there', async () => {
    const disk = createFilesFake({ texts: { [copyIn('2026-09-05')]: 'mine\n' }, directories: archive('2026-09-05') });
    const asked: string[] = [];
    const staying: Stays = async (folder, copy) => {
      asked.push(`${folder} ${copy}`);
      return true;
    };
    expect(await copyOn(disk, staying)(NOTE, 'mine\n')).toEqual({ ok: true, value: { copy: copyIn('2026-09-05'), isNew: false } });
    expect(asked).toEqual([`2026-09-05 ${copyIn('2026-09-05')}`]);

    expect(await copyOn(disk, async () => false)(NOTE, 'mine\n')).toEqual({ ok: true, value: { copy: copyIn('2026-09-10'), isNew: true } });
  });

  it('stands for no other text', async () => {
    const disk = createFilesFake({ texts: { [copyIn('2026-09-05')]: 'other\n' }, directories: archive('2026-09-05') });

    expect(await copyOn(disk)(NOTE, 'mine\n')).toEqual({ ok: true, value: { copy: copyIn('2026-09-10'), isNew: true } });
    expect(disk.written.get(copyIn('2026-09-05'))).toBe('other\n');
  });

  it('stands for no other bytes', async () => {
    const [mine, other] = [Uint8Array.from([0xe9, 0x0a]), Uint8Array.from([0xe8, 0x0a])];
    const disk = createFilesFake({ directories: archive('2026-09-05') });
    disk.binary.set(NOTE, mine);
    disk.binary.set(copyIn('2026-09-05'), other);

    expect(await copyOn(disk)(NOTE, new TextDecoder().decode(mine))).toEqual({ ok: true, value: { copy: copyIn('2026-09-10'), isNew: true } });
    expect(disk.binary.get(copyIn('2026-09-10'))).toEqual(mine);
  });

  it('is looked for only in the folder of today when the disk does not say which folders there are', async () => {
    const disk = createFilesFake({ failListWith: { kind: 'read-failed', path: 'kb/_archive', message: 'held open' } });
    const read: string[] = [];
    const counted: Files = {
      ...disk,
      readText: async (path) => {
        read.push(path);
        return disk.readText(path);
      },
    };
    await copyOn(counted)(NOTE, 'mine\n');

    expect(read).toEqual([copyIn('2026-09-10')]);
  });
});

describe('a note of which the text says all', () => {
  it('is copied also when the disk does not give its bytes', async () => {
    const disk = createFilesFake();
    const closed: Files = { ...disk, readBytes: async (path) => ({ ok: false, error: { kind: 'read-failed', path, message: 'held open' } }) };

    expect(await copyOn(closed)(NOTE, 'mine\n')).toEqual({ ok: true, value: { copy: copyIn('2026-09-10'), isNew: true } });
    expect(disk.written.get(copyIn('2026-09-10'))).toBe('mine\n');
  });
});

describe('a copy that the disk refuses', () => {
  it('is an error, for a text and for bytes', async () => {
    const bytes = Uint8Array.from([0xe9, 0x0a]);
    const disk = createFilesFake({ failWritesMatching: '_archive', failByteWritesMatching: '_archive' });
    disk.binary.set(NOTE, bytes);
    const refused = { ok: false, error: { kind: 'write-failed', path: copyIn('2026-09-10'), message: `cannot write ${copyIn('2026-09-10')}` } } as const;

    expect(await copyOn(disk)(NOTE, 'mine\n')).toEqual(refused);
    expect(await copyOn(disk)(NOTE, new TextDecoder().decode(bytes))).toEqual(refused);
  });
});
