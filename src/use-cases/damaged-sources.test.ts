import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createListSyncedSources } from './list-synced-sources.ts';
import type { UnusableSource } from './list-synced-sources.ts';
import type { Files } from './ports/files.ts';

const RECORD = 'kb/To Do/Tasks/.sync-state.json';
const DIRECTORIES = { kb: ['To Do'], 'kb/To Do': ['Tasks'] };

const toldOf = async (files: Files): Promise<ReadonlyArray<UnusableSource>> => {
  const told: UnusableSource[] = [];
  const listed = await createListSyncedSources({ files, logger: createLoggerFake(), kbRoot: 'kb' })((one) => told.push(one));
  expect(listed).toEqual({ ok: true, value: [] });
  return told;
};

const lost = (kept: string): UnusableSource => ({
  kind: 'todo',
  folder: 'To Do/Tasks',
  name: 'Tasks',
  error: {
    step: 'readState',
    cause: 'damaged',
    message:
      `${RECORD} is damaged and does not say any more what it is the record of.${kept} The files of Tasks stay, and no run brings anything new to them. ` +
      'Run ask-marcel-office-sync and choose Tasks again. If Tasks has another name in Microsoft 365 now, choose it under that name, and move the folder kb/To Do/Tasks out of your copy.',
  },
});

describe('what a person is told of a source whose record is damaged', () => {
  it('is how to choose it again, when nothing says any more which one it is', async () => {
    expect(await toldOf(createFilesFake({ directories: DIRECTORIES, texts: { [RECORD]: 'broken' } }))).toEqual([lost('')]);
  });

  it('is also where the newest copy of the damaged record is, when an earlier run put it aside', async () => {
    const copyOn = (day: string): string => `kb/_archive/${day}/To Do/Tasks/.sync-state.json`;
    const days = ['2026-12-20', '2026-12-24', '2026-12-22', '2026-12-25'];
    const texts = { [RECORD]: 'broken', [copyOn('2026-12-20')]: 'x', [copyOn('2026-12-24')]: 'x', [copyOn('2026-12-22')]: 'x' };

    expect(await toldOf(createFilesFake({ directories: { ...DIRECTORIES, 'kb/_archive': days }, texts }))).toEqual([lost(` The damaged one is kept in ${copyOn('2026-12-24')}.`)]);
  });

  it('is that the next run reads all of it again, when the record still says which one it is', async () => {
    const whole = { version: 1, source: { kind: 'todo', id: 'l1', name: 'Tasks' }, lastRun: '2026-12-24T09:00:00Z', tasks: { t1: {} } };
    const cut = JSON.stringify(whole, undefined, 2).slice(0, -8);

    expect(await toldOf(createFilesFake({ directories: DIRECTORIES, texts: { [RECORD]: cut } }))).toEqual([
      {
        ...lost(''),
        error: {
          step: 'readState',
          cause: 'damaged',
          message: `${RECORD} is damaged. A run that is no dry run keeps a copy of it and reads everything of this source again.`,
        },
      },
    ]);
  });

  it('is that the disk refuses a file, and not that the source is lost, while the file beside the record cannot be read', async () => {
    const files = createFilesFake({ directories: DIRECTORIES, texts: { [RECORD]: 'broken' } });
    const beside = 'kb/To Do/Tasks/.sync-cursor.json';
    const readText: Files['readText'] = async (path) => (path === beside ? err({ kind: 'read-failed', path, message: 'held open' }) : files.readText(path));
    const [told, ...others] = await toldOf({ ...files, readText });

    expect(told?.error).toMatchObject({ step: 'readState', cause: 'read-failed' });
    expect(told?.error.message).toStartWith(`${beside} cannot be read (held open).`);
    expect(others).toStrictEqual([]);
  });
});
