import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createListSyncedSources } from './list-synced-sources.ts';
import type { UnusableSource } from './list-synced-sources.ts';
import type { Files, FilesError } from './ports/files.ts';

const refusal = (path: string): FilesError => ({ kind: 'read-failed', path, message: 'EACCES: denied' });

const list = async (
  seed: FilesFakeSeed,
  refused: string
): Promise<{ readonly listed: Awaited<ReturnType<ReturnType<typeof createListSyncedSources>>>; readonly told: ReadonlyArray<UnusableSource> }> => {
  const disk = createFilesFake(seed);
  const files: Files = {
    ...disk,
    readText: async (path) => (path === refused ? err(refusal(path)) : disk.readText(path)),
    listDirectoryNames: async (path) => (path === refused ? err(refusal(path)) : disk.listDirectoryNames(path)),
  };
  const told: UnusableSource[] = [];
  const listed = await createListSyncedSources({ files, logger: createLoggerFake(), kbRoot: 'kb' })((one) => told.push(one));
  return { listed, told };
};

const MAILBOX = '{"source":{"kind":"mailbox","id":"me","name":"Mailbox"}}';
const COPY: FilesFakeSeed = { directories: { kb: ['Mailbox', 'Teams', 'Mine'], 'kb/Teams': ['Leads'], 'kb/Mine': [] }, texts: { 'kb/Mailbox/.sync-state.json': MAILBOX } };

describe('the sources of a copy', () => {
  it('that hold a state are listed, and nothing is told of a folder without one', async () => {
    const { listed, told } = await list(COPY, '');
    expect([listed.ok && listed.value.map(({ name }) => name), told]).toEqual([['Mailbox'], []]);
  });

  it('whose state the disk refuses are told with the reason, and the others are listed', async () => {
    const { listed, told } = await list(COPY, 'kb/Teams/Leads/.sync-state.json');
    expect(listed.ok && listed.value.map(({ name }) => name)).toEqual(['Mailbox']);
    expect(told).toEqual([
      expect.objectContaining({ kind: 'team', folder: 'Teams/Leads', name: 'Leads', error: expect.objectContaining({ step: 'readState', cause: 'read-failed' }) }),
    ]);
  });

  it('that are in a folder the disk refuses are told by that folder', async () => {
    const { told } = await list(COPY, 'kb/Teams');
    expect(told).toEqual([
      {
        kind: 'team',
        folder: 'Teams',
        name: 'Teams',
        error: {
          step: 'listFolder',
          cause: 'read-failed',
          message: 'kb/Teams cannot be read (EACCES: denied). You can have no right to read it, or its disk is not there. Nothing in it was changed, and the next run tries again.',
        },
      },
    ]);
  });

  it('whose record says nothing are told with the newest copy of it', async () => {
    const archive = 'kb/_archive';
    const state = 'Teams/Leads/.sync-state.json';
    const texts = Object.fromEntries(
      [['kb', ''], ...['2026-01-02', '2026-01-03'].map((day) => [`${archive}/${day}`, '{'])].map(([root, text]) => [`${root}/${state}`, text ?? ''])
    );
    const { told } = await list({ directories: { ...COPY.directories, [archive]: ['2026-01-02', '2026-01-03', '2026-01-04'] }, texts }, '');
    expect(told.map(({ error }) => error.message)).toEqual([
      `kb/${state} is damaged and does not say any more what it is the record of. The damaged one is kept in ${archive}/2026-01-03/${state}. The files of Leads stay, and no run brings anything new to them. Run ask-marcel-office-sync and choose Leads again. If Leads has another name in Microsoft 365 now, choose it under that name, and move the folder kb/Teams/Leads out of your copy.`,
    ]);
  });

  it('are not told of a folder that a person made', async () => {
    expect((await list(COPY, 'kb/Mine')).told).toStrictEqual([]);
    expect((await list(COPY, 'kb/Mine/.sync-state.json')).told).toStrictEqual([]);
  });

  it('are not none when the disk refuses the whole copy', async () => {
    expect((await list(COPY, 'kb')).listed).toMatchObject({ ok: false, error: { step: 'listFolder', cause: 'read-failed' } });
  });
});
