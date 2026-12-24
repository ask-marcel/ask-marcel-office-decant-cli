import { describe, expect, it } from 'bun:test';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { LockGuard } from './lock-guard.ts';
import { createLockGuard } from './lock-guard.ts';
import type { FilesError } from './ports/files.ts';

const [OWN, OTHER] = ['{"pid":1}\n', '{"pid":2}\n'];
const errorOf = (kind: 'not-found' | 'read-failed'): Result<string, FilesError> => err({ kind, path: 'C:/kb/.sync.lock', message: 'no text' });

type Scene = { readonly guard: LockGuard; readonly stopped: string[]; readonly disk: { now: number; text: Result<string, FilesError>; reads: number } };
const sceneOf = (): Scene => {
  const disk = { now: 1_000_000, text: ok(OWN) as Result<string, FilesError>, reads: 0 };
  const stopped: string[] = [];
  const read = async (): Promise<Result<string, FilesError>> => {
    disk.reads += 1;
    return disk.text;
  };
  return { guard: createLockGuard({ lock: { read }, now: () => disk.now, stop: (message) => stopped.push(message), kbRoot: 'C:/kb' }), stopped, disk };
};

describe('a run whose lock another run took over', () => {
  it('stops at the next look, with one sentence for the person', async () => {
    const { guard, stopped, disk } = sceneOf();
    guard.keep(OWN);
    await guard.look();
    expect(stopped).toStrictEqual([]);

    disk.text = ok(OTHER);
    await guard.look();

    expect(stopped).toEqual(['This run stopped, because another run took over C:/kb while this computer slept or did not answer. All that it saved stays. Run again later.']);
  });

  it('stops also when the other run ended and its lock is gone', async () => {
    const { guard, stopped, disk } = sceneOf();
    guard.keep(OWN);
    disk.text = errorOf('not-found');
    await guard.look();

    expect(stopped).toHaveLength(1);
  });

  it('goes on when the lock cannot be read for a moment, and looks again before the next write', async () => {
    const { guard, stopped, disk } = sceneOf();
    guard.keep(OWN);
    disk.now += 600_000;
    disk.text = errorOf('read-failed');
    await guard.beforeWrite();
    expect(stopped).toStrictEqual([]);

    disk.text = ok(OTHER);
    await guard.beforeWrite();
    expect(stopped).toHaveLength(1);
  });

  it('looks before a write only when the last look is more than 30 seconds ago, by a clock that went on or back', async () => {
    const { guard, disk } = sceneOf();
    guard.keep(OWN);
    disk.now += 30_000;
    await guard.beforeWrite();
    expect(disk.reads).toBe(0);

    disk.now += 1;
    await guard.beforeWrite();
    await guard.beforeWrite();
    expect(disk.reads).toBe(1);

    disk.now -= 30_001;
    await guard.beforeWrite();
    expect(disk.reads).toBe(2);
  });

  it('does not look before it has the lock, and not after it let it go', async () => {
    const { guard, stopped, disk } = sceneOf();
    disk.text = ok(OTHER);
    await guard.beforeWrite();
    guard.keep(OWN);
    guard.free();
    await guard.look();

    expect([stopped, disk.reads]).toEqual([[], 0]);
  });

  it('does not stop when it lets the lock go during the look', async () => {
    const { guard, stopped, disk } = sceneOf();
    guard.keep(OWN);
    disk.text = errorOf('not-found');
    const looking = guard.look();
    guard.free();
    await looking;

    expect(stopped).toStrictEqual([]);
  });
});
