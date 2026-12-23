import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createHoldStore } from '../use-cases/hold-store.ts';
import type { HoldStore } from '../use-cases/hold-store.ts';
import type { LockFile } from '../use-cases/ports/lock-file.ts';
import type { DriveReaderError } from '../use-cases/ports/drive-reader.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, EXIT_STOPPED } from './exit-code.ts';
import { CHOSEN, BUSY, SIGNED_OUT, SITE, DOCS, GENERAL, liveFiles, worldOf, run, update, missing, chosen, nothingLeft, pathsUnder } from '../test-helpers/first-copy-world.ts';

describe('a first copy that stops in the middle', () => {
  it('a sign-in that ended stops the run, and the next update brings every source', async () => {
    const world = worldOf();
    world.refused.set(DOCS.id, SIGNED_OUT);
    const first = await run(world, { every: ['site', 'team', 'plan'] });
    expect(first.exit).toBe(EXIT_STOPPED);
    expect(world.asked).not.toContain(GENERAL.id);
    world.refused.clear();

    expect((await update(world)).exit).toBe(EXIT_DONE);
    expect(pathsUnder(world, 'Projects/Documents').length).toBeGreaterThan(0);
    expect(pathsUnder(world, 'Archive/').length).toBeGreaterThan(0);
    expect(pathsUnder(world, 'First of channel-1')).toHaveLength(1);
    nothingLeft(world);
  });

  it('a sign-in that ended while the lists are read keeps what was chosen', async () => {
    const world = worldOf();
    world.refused.set('teams', SIGNED_OUT);
    expect((await run(world, { every: ['team', 'plan'], mailbox: true })).exit).toBe(EXIT_STOPPED);
    world.refused.clear();

    const later = await update(world);

    expect(later.exit).toBe(EXIT_DONE);
    expect(later.runs.map((one) => one.source)).toEqual(['Mailbox', 'Sales', 'Offsite', 'Budget']);
    nothingLeft(world);
  });

  it('a run killed while it reads a source is finished by the next update', async () => {
    const world = worldOf();
    const killed = { ...world, files: { ...world.files } };
    const stop = new Error('killed');
    killed.refused.get = (key) => {
      if (key === GENERAL.id) throw stop;
      return undefined;
    };
    await expect(run(killed, { every: ['site', 'team', 'plan'] })).rejects.toBe(stop);
    const after = { ...world, refused: new Map<string, DriveReaderError>() };

    const later = await update(after);

    expect(later.exit).toBe(EXIT_DONE);
    expect(pathsUnder(after, 'First of channel-1')).toHaveLength(1);
    expect(later.runs.map((one) => one.source)).toContain('Budget');
    nothingLeft(after);
  });

  it('a full disk stops the run, and the next update brings the rest', async () => {
    const disk = liveFiles();
    let full = true;
    const world = worldOf({
      ...disk,
      writeText: async (path, text) =>
        full && path.includes('/Teams/') ? err({ kind: 'write-failed', path, message: 'ENOSPC: no space left on device, write' }) : disk.writeText(path, text),
    });
    const first = await run(world, { every: ['team', 'plan'] });
    expect(first.exit).toBe(EXIT_STOPPED);
    expect(world.asked).not.toContain('tasks of plan-1');
    full = false;

    expect((await update(world)).exit).toBe(EXIT_DONE);
    nothingLeft(world);
  });

  it('a disk that takes nothing more stops the run with the write that failed first, and not with that of its own list', async () => {
    const disk = liveFiles();
    let full = false;
    const world = worldOf({
      ...disk,
      writeText: async (path, text) => {
        full ||= path.includes('/Teams/');
        return full ? err({ kind: 'write-failed', path, message: 'ENOSPC: no space left on device, write' }) : disk.writeText(path, text);
      },
    });

    const stopped = await run(world, { every: ['team', 'plan'] });

    expect(stopped.exit).toBe(EXIT_STOPPED);
    expect(stopped.message).toBe('ENOSPC: no space left on device, write');
  });

  it('a choice that cannot be written down stops the run before it copies anything', async () => {
    const disk = liveFiles();
    const world = worldOf({
      ...disk,
      writeText: async (path, text) => (path === CHOSEN ? err({ kind: 'write-failed', path, message: 'EACCES: permission denied' }) : disk.writeText(path, text)),
    });

    const first = await run(world, { every: ['site'] });

    expect(first.exit).toBe(EXIT_STOPPED);
    expect(world.asked).toStrictEqual([]);
  });

  it('a choice that cannot be read stops the update, and the file stays as it is', async () => {
    const world = worldOf();
    world.files.written.set(CHOSEN, '{ not json');

    const ran = await update(world);

    expect(ran.exit).toBe(EXIT_STOPPED);
    expect(ran.message).toContain(CHOSEN);
    expect(world.files.written.get(CHOSEN)).toBe('{ not json');
  });

  it('a dry run writes nothing down', async () => {
    const world = worldOf();
    world.refused.set(DOCS.id, BUSY);

    await run(world, { every: ['site'], dryRun: true });

    expect(world.files.written.has(CHOSEN)).toBe(false);
  });

  it('a dry run that nothing refused does not say that the first copy misses something', async () => {
    const ran = await run(worldOf(), { every: ['site'], dryRun: true });

    expect([ran.exit, missing(ran)]).toEqual([EXIT_DONE, undefined]);
  });
});

describe('two runs at the same time', () => {
  it('the second one does no work while the first holds the copy, so no entry of either is lost', async () => {
    const world = worldOf();
    world.refused.set(DOCS.id, BUSY);
    let held: string | undefined;
    const lock: LockFile = {
      create: async (record) => {
        if (held !== undefined) return ok('exists');
        held = record;
        return ok('created');
      },
      read: async () => (held === undefined ? err({ kind: 'not-found', path: 'lock', message: 'none' }) : ok(held)),
      remove: async () => {
        held = undefined;
        return ok(undefined);
      },
    };
    const holdOf = (pid: number): HoldStore => createHoldStore({ lock, alive: () => true, pid, clock: createClockFake(), kbRoot: 'kb' });

    const [first, second] = await Promise.all([holdOf(1)('sync', async () => run(world, { every: ['site', 'team'] })), holdOf(2)('update', async () => update(world))]);

    expect(first.ok && first.value.exit).toBe(EXIT_DONE_WITH_FAILURES);
    expect(second.ok === false && second.error.kind).toBe('held');
    expect(chosen(world).sources.map((one) => one.id)).toEqual([SITE.id]);
    world.refused.clear();
    const later = await holdOf(2)('update', async () => update(world));
    expect(later.ok && later.value.exit).toBe(EXIT_DONE);
    nothingLeft(world);
  });
});
