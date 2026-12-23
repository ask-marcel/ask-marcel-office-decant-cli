import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import { parseSettings } from '../domain/sync-window.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLockFileFake } from '../test-helpers/lock-file-fake.ts';
import { takeOverOldFiles } from './old-names.ts';

const OLD = 'kb/.decant.json';
const NEW = 'kb/.sync-settings.json';
const SETTINGS = '{ "sinceDays": 7, "timezone": "Europe/Paris" }';

const take = async (files: FilesFake): Promise<FilesFake> => {
  expect(await takeOverOldFiles({ files, oldLock: createLockFileFake({}), alive: () => false, kbRoot: 'kb' })).toEqual(ok(undefined));
  return files;
};

const noticeAfterMove = async (): Promise<string> => (await take(createFilesFake({ texts: { [OLD]: SETTINGS } }))).written.get(OLD) ?? '';

// The notice comes after the move, so a program killed between the two leaves none.
describe('a move of the settings that was killed on its way', () => {
  it('after the settings had their new name gets its notice from the next run, one time, and the old program stops at it', async () => {
    const files = await take(createFilesFake({ texts: { [NEW]: SETTINGS } }));
    await take(files);

    expect(files.written.get(NEW)).toBe(SETTINGS);
    expect(files.written.get(OLD)).toBe(await noticeAfterMove());
    expect(parseSettings(files.written.get(OLD) ?? '').ok).toBe(false);
    expect(files.writeLog).toEqual([OLD]);
  });

  it('before the old file was removed gets its notice too, since both files are the same settings', async () => {
    const files = await take(createFilesFake({ texts: { [NEW]: SETTINGS, [OLD]: SETTINGS } }));

    expect(files.written.get(NEW)).toBe(SETTINGS);
    expect(files.written.get(OLD)).toBe(await noticeAfterMove());
  });
});

describe('no notice is written', () => {
  it('in a folder that has no settings yet', async () => {
    expect((await take(createFilesFake())).writeLog).toStrictEqual([]);
  });

  it('while nobody can say that the old name is free', async () => {
    const files = createFilesFake({ texts: { [NEW]: SETTINGS } });
    await take({ ...files, exists: async (path) => err({ kind: 'read-failed', path, message: 'busy' }) });

    expect(files.writeLog).toStrictEqual([]);
  });
});
