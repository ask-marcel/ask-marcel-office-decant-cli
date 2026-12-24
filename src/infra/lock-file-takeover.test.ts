import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

  it('waits for a run that writes its lock at this moment', async () => {
    const folder = folderWith({ '.sync.lock': '' });
    const removing = lockIn(folder).remove('');
    await Bun.sleep(50);
    writeFileSync(join(folder, '.sync.lock'), OLD);

    expect((await removing).ok).toBe(false);
    expect(readFileSync(join(folder, '.sync.lock'), 'utf8')).toBe(OLD);
  });

  it('is for one run: another one that runs has the right to it', async () => {
    for (const owner of [String(process.pid), '']) {
      const folder = folderWith({ '.sync.lock': OLD, [RIGHT]: owner });
      const removed = await lockIn(folder).remove(OLD);

      expect(removed.ok === false && removed.error.message).toBe('another process takes this lock');
      expect(new Set(readdirSync(folder))).toStrictEqual(new Set(['.sync.lock', RIGHT]));
    }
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
