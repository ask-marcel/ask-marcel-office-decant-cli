import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLockFileFake } from '../test-helpers/lock-file-fake.ts';
import type { LockFileFake } from '../test-helpers/lock-file-fake.ts';
import type { OldFilesRefused } from './old-names.ts';
import { readSettings, takeOverOldFiles } from './old-names.ts';
import type { Result } from '../domain/result.ts';
import { parseSettings } from '../domain/sync-window.ts';

const OLD = 'kb/.decant.json';
const NEW = 'kb/.sync-settings.json';
const SETTINGS = '{ "sinceDays": 7, "timezone": "Europe/Paris", "pruneDays": 30 }';
const LOCK = `${JSON.stringify({ pid: 1234, started: '2026-12-02T08:59:00.000Z', command: 'update' })}\n`;

type Taken = { readonly files: FilesFake; readonly oldLock: LockFileFake; readonly outcome: Result<void, OldFilesRefused> };

const take = async (seed: FilesFakeSeed, lock?: string, running = false): Promise<Taken> => {
  const files = createFilesFake(seed);
  const oldLock = createLockFileFake({ text: lock });
  return { files, oldLock, outcome: await takeOverOldFiles({ files, oldLock, alive: () => running, kbRoot: 'kb' }) };
};

describe('a knowledge base from before the program had its name of today', () => {
  it('its settings go to the new name with every value, and a notice for the old program is at the old name', async () => {
    const { files, outcome } = await take({ texts: { [OLD]: SETTINGS } });

    expect(outcome).toEqual(ok(undefined));
    expect([...files.written.keys()]).toEqual([NEW, OLD]);
    expect(files.written.get(NEW)).toBe(SETTINGS);
    expect(JSON.parse(files.written.get(OLD) ?? '')).toEqual({
      movedTo: '.sync-settings.json',
      message: 'ask-marcel-office-sync uses this folder now. Do not run decant here again, whatever its message says. Remove its package: ask-marcel-decant.',
      timezone: 'Europe/Paris',
    });
  });

  it('settings at the new name win, and the old file stays', async () => {
    const { files, outcome } = await take({ texts: { [OLD]: SETTINGS, [NEW]: '{ "since": "all" }' } });

    expect(outcome).toEqual(ok(undefined));
    expect([files.written.get(NEW), files.written.get(OLD)]).toEqual(['{ "since": "all" }', SETTINGS]);
  });

  it('a knowledge base with no old file is not touched', async () => {
    const { files, oldLock, outcome } = await take({});

    expect(outcome).toEqual(ok(undefined));
    expect([files.moves, oldLock.removals]).toEqual([[], []]);
  });

  it('settings that cannot be renamed stop the run, with the two paths and the cause', async () => {
    const { files, outcome } = await take({ texts: { [OLD]: SETTINGS }, failMoveWith: { kind: 'write-failed', path: NEW, message: 'EBUSY: the file is open' } });

    expect(outcome).toEqual(err({ kind: 'move-failed', message: `cannot rename ${OLD} to ${NEW}: EBUSY: the file is open` }));
    expect(files.written.get(OLD)).toBe(SETTINGS);
  });

  it('a process of the old version that writes now stops the run before the settings move, and is named with its own lock file', async () => {
    const { files, oldLock, outcome } = await take({ texts: { [OLD]: SETTINGS } }, LOCK, true);

    expect(outcome.ok === false && outcome.error.kind).toBe('held');
    expect(outcome.ok === false && outcome.error.message).toContain('process 1234 (update, started 2026-12-02T08:59:00.000Z)');
    expect(outcome.ok === false && outcome.error.message).toContain('delete kb/.decant.lock.');
    expect([files.moves, oldLock.removals]).toEqual([[], []]);
  });

  it('an old lock whose process is gone is deleted, and the settings move', async () => {
    const { files, oldLock, outcome } = await take({ texts: { [OLD]: SETTINGS } }, LOCK);

    expect(outcome).toEqual(ok(undefined));
    expect(oldLock.text).toBeUndefined();
    expect(files.written.get(NEW)).toBe(SETTINGS);
  });
});

// Version 0.1.1 reads its settings strictly: with no file it reaches everything, and with a file that
// names no day it stops before it looks at a source.
describe('the notice for the old program', () => {
  const noticeOf = async (settings: string): Promise<string> => (await take({ texts: { [OLD]: settings } })).files.written.get(OLD) ?? '';

  it('says no reach, so the old program stops, whatever the settings were', async () => {
    for (const settings of [SETTINGS, '{ "since": "all" }', 'not JSON']) {
      const notice = await noticeOf(settings);

      expect([settings, notice.includes('movedTo'), parseSettings(notice).ok]).toEqual([settings, true, false]);
    }
  });

  it('names no zone when the settings had none', async () => {
    expect(JSON.parse(await noticeOf('{ "since": "all" }'))).not.toHaveProperty('timezone');
  });

  it('stays as it is in the runs after, and is never taken for settings', async () => {
    const notice = await noticeOf(SETTINGS);
    const moved = await take({ texts: { [NEW]: SETTINGS, [OLD]: notice } });
    const cleared = await take({ texts: { [OLD]: notice } });

    expect([...moved.files.written]).toEqual([
      [NEW, SETTINGS],
      [OLD, notice],
    ]);
    expect(cleared.outcome).toEqual(ok(undefined));
    expect([...cleared.files.written]).toEqual([[OLD, notice]]);
    expect(await readSettings(cleared.files, 'kb')).toMatchObject({ ok: false, error: { kind: 'not-found', path: NEW } });
  });

  it('is not written over the settings of an old program that ran again', async () => {
    const { files } = await take({ texts: { [NEW]: SETTINGS, [OLD]: '{ "since": "all" }' } });

    expect(files.written.get(OLD)).toBe('{ "since": "all" }');
  });

  it('that cannot be written stops no run, because the settings have their new name already', async () => {
    const { files, outcome } = await take({ texts: { [OLD]: SETTINGS }, failWritesMatching: '.decant.json' });

    expect(outcome).toEqual(ok(undefined));
    expect([...files.written]).toEqual([[NEW, SETTINGS]]);
  });
});

// A run that writes moves the settings first. A dry run moves nothing, so it reads them where they are.
describe('the settings of a knowledge base', () => {
  it.each([
    ['at the new name', { [NEW]: '{ "since": "all" }', [OLD]: SETTINGS }, { path: NEW, text: '{ "since": "all" }' }],
    ['at the old name when there are none at the new one', { [OLD]: SETTINGS }, { path: OLD, text: SETTINGS }],
  ])('are read %s', async (_where, texts, read) => {
    expect(await readSettings(createFilesFake({ texts }), 'kb')).toEqual(ok(read));
  });

  it('that are at neither name are not found at the new one, and a file that cannot be read is no reason to look at the old one', async () => {
    const denied = { kind: 'read-failed', path: NEW, message: 'permission denied' } as const;

    expect(await readSettings(createFilesFake(), 'kb')).toMatchObject({ ok: false, error: { kind: 'not-found', path: NEW } });
    expect(await readSettings(createFilesFake({ failReadWith: denied }), 'kb')).toEqual(err(denied));
  });
});
