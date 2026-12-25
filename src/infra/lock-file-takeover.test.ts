import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLockFileAt } from './lock-file.ts';

const root = mkdtempSync(join(tmpdir(), 'contoso-takeover-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const NOBODY = 2_147_483_000;
const OLD = '{"pid":1}\n';
// The file that gives the right to delete the lock with the text OLD.
const RIGHT = '.sync.lock.c43b77bc04c08c15.0';
const folderWith = (files: Readonly<Record<string, string>>): string => {
  const folder = mkdtempSync(join(root, 'kb-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return folder;
};
const lockIn = (folder: string): ReturnType<typeof createLockFileAt> => createLockFileAt(join(folder, '.sync.lock'));

describe('the read of a lock', () => {
  it('says that it is gone only when its folder is there: a shared folder can go away for a moment', async () => {
    const [gone, away] = [await lockIn(folderWith({})).read(), await lockIn(join(root, 'away')).read()];

    expect([gone.ok || gone.error.kind, away.ok || away.error.kind]).toEqual(['not-found', 'read-failed']);
  });

  // Windows says there that no such file exists.
  it.skipIf(process.platform === 'win32')('says that it cannot be read when its folder is a file', async () => {
    const read = await lockIn(join(folderWith({ note: 'text' }), 'note')).read();

    expect(read.ok || read.error.kind).toBe('read-failed');
  });

  it('says that it cannot be read when a file is there', async () => {
    const read = await createLockFileAt(folderWith({})).read();

    expect(read.ok || read.error.kind).toBe('read-failed');
  });
});

describe('the delete of a lock that holds nothing', () => {
  it('deletes the text that the run read, and leaves no other file', async () => {
    const folder = folderWith({ '.sync.lock': OLD });

    expect((await lockIn(folder).remove(OLD)).ok).toBe(true);
    expect(readdirSync(folder)).toStrictEqual([]);
  });

  it('leaves a lock that another run made in the meantime', async () => {
    const folder = folderWith({ '.sync.lock': '{"pid":2}\n' });
    const removed = await lockIn(folder).remove(OLD);

    expect(removed.ok === false && removed.error.message).toBe('another process has this lock now');
    expect(readFileSync(join(folder, '.sync.lock'), 'utf8')).toBe('{"pid":2}\n');
    expect(readdirSync(folder)).toStrictEqual(['.sync.lock']);
  });

  it('leaves a lock with no text or a cut one for a minute, because a run can be writing it', async () => {
    for (const text of ['', '{"pid":']) {
      const folder = folderWith({ '.sync.lock': text });
      const removed = await lockIn(folder).remove(text);

      expect(removed.ok === false && removed.error.message).toBe('another process writes it now. Run again in one minute');
      expect(readdirSync(folder)).toStrictEqual(['.sync.lock']);

      const before = new Date(Date.now() - 61_000);
      utimesSync(join(folder, '.sync.lock'), before, before);
      expect((await lockIn(folder).remove(text)).ok).toBe(true);
    }
  });

  it('a cut lock with a time far in the future, from a wrong clock, holds nobody until that time', async () => {
    const folder = folderWith({ '.sync.lock': '{"pid":' });
    const later = new Date(Date.now() + 365 * 86_400_000);
    utimesSync(join(folder, '.sync.lock'), later, later);

    expect((await lockIn(folder).remove('{"pid":')).ok).toBe(true);
    expect(readdirSync(folder)).toStrictEqual([]);
  });

  it('writes the process and the place of the run that has the right, so that a later run can judge it', async () => {
    const folder = folderWith({ '.sync.lock': OLD });
    const written: Array<readonly [string, string]> = [];
    const lock = createLockFileAt(join(folder, '.sync.lock'), async (path, text) => {
      written.push([path, text]);
      writeFileSync(path, text);
    });
    await lock.remove(OLD, 'here a');

    expect(written).toEqual([[join(folder, RIGHT), `${process.pid} here a`]]);
  });

  it('a cut lock that is gone in the meantime is no lock to delete', async () => {
    const folder = folderWith({});

    expect((await lockIn(folder).remove('')).ok).toBe(false);
    expect(readdirSync(folder)).toStrictEqual([]);
  });

  it('deletes only the lock that it judged: not the next one, which has no text either while another run makes it', async () => {
    const folder = folderWith({ '.sync.lock': '' });
    const path = join(folder, '.sync.lock');
    utimesSync(path, new Date(0), new Date(0));
    // The other run comes at the moment at which this one gets the right.
    const lock = createLockFileAt(path, async (right, text) => {
      writeFileSync(right, text);
      rmSync(path);
      writeFileSync(path, '');
    });

    expect((await lock.remove('')).ok).toBe(false);
    expect(readdirSync(folder)).toStrictEqual(['.sync.lock']);
  });

  it('asks for no right when no file is there', async () => {
    const asked: string[] = [];
    const lock = createLockFileAt(join(folderWith({}), '.sync.lock'), async (path) => {
      asked.push(path);
    });

    expect((await lock.remove('')).ok).toBe(false);
    expect(asked).toStrictEqual([]);
  });

  it('a run whose lock another one took over before its text was in the file does not have it', async () => {
    const folder = folderWith({});
    const lock = createLockFileAt(join(folder, '.sync.lock'), async (path) => writeFileSync(path, OLD));

    expect(await lock.create('{"pid":2}\n')).toStrictEqual({ ok: true, value: 'exists' });
  });

  it('is for one run: another one that runs has the right to it', async () => {
    for (const owner of [String(process.pid), '']) {
      const folder = folderWith({ '.sync.lock': OLD, [RIGHT]: owner });
      const removed = await lockIn(folder).remove(OLD);

      expect(removed.ok === false && removed.error.message).toBe(`another process takes it now. When this message stays, delete ${join(folder, RIGHT)}`);
      expect(new Set(readdirSync(folder))).toStrictEqual(new Set(['.sync.lock', RIGHT]));
    }
  });

  it('keeps its place: one of another computer or container stays, one of this place whose process is gone does not', async () => {
    for (const [owner, isRemoved] of [
      [`${NOBODY} there`, false],
      [String(NOBODY), false],
      [`${NOBODY} here a`, true],
    ] as const) {
      const folder = folderWith({ '.sync.lock': OLD, [RIGHT]: owner });

      expect((await lockIn(folder).remove(OLD, 'here a')).ok).toBe(isRemoved);
    }
    const folder = folderWith({ '.sync.lock': OLD, [RIGHT]: `${NOBODY} there` });
    expect((await lockIn(folder).remove(OLD)).ok).toBe(false);
  });

  it('goes to the next run when the one that has the right is gone', async () => {
    const folder = folderWith({ '.sync.lock': OLD, [RIGHT]: String(NOBODY) });

    expect((await lockIn(folder).remove(OLD)).ok).toBe(true);
    expect(readdirSync(folder)).toStrictEqual([RIGHT]);
  });

  it('a folder that is not there gives no right, and the cause says so', async () => {
    expect((await lockIn(join(root, 'nowhere')).remove(OLD)).ok).toBe(false);
  });
});
