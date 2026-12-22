import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLockFileAt, processAlive } from './lock-file.ts';

const root = mkdtempSync(join(tmpdir(), 'contoso-lock-'));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('the lock file of a knowledge base on disk', () => {
  it('the first create makes the file and its folder, and a second create finds the file there and leaves it', async () => {
    const path = join(root, 'first-run', 'kb', '.sync.lock');
    const lock = createLockFileAt(path);

    expect(await lock.create('one')).toEqual({ ok: true, value: 'created' });
    expect(await lock.create('two')).toEqual({ ok: true, value: 'exists' });
    expect(readFileSync(path, 'utf8')).toBe('one');
    expect(await lock.read()).toEqual({ ok: true, value: 'one' });
  });

  it('a removed lock is gone, and a remove of a lock that is not there is no error', async () => {
    const path = join(root, 'removed', '.sync.lock');
    const lock = createLockFileAt(path);
    await lock.create('one');

    expect(await lock.remove()).toEqual({ ok: true, value: undefined });
    expect(await lock.remove()).toEqual({ ok: true, value: undefined });
    expect((await lock.read()).ok).toBe(false);
  });

  it('a lock in a folder that is a file cannot be made, and the cause says so', async () => {
    const blocker = join(root, 'blocker');
    writeFileSync(blocker, 'a file');
    const made = await createLockFileAt(join(blocker, '.sync.lock')).create('one');

    expect(made.ok === false && made.error.kind).toBe('write-failed');
  });

  it('this process runs, and a process id that no process has does not', () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(2_147_483_000)).toBe(false);
  });
});
