import { afterEach, describe, expect, it } from 'bun:test';
import { createBunSpawn } from './convert-in-child.ts';

// Capital and small letters: Windows takes both for one name, and a program sees the letters as they were written.
const NAME = 'Sync_Child_Env_Test';
const PRINT = 'console.log(JSON.stringify(Object.entries(process.env)))';

type Entries = ReadonlyArray<readonly [string, string]>;
const sorted = (entries: Entries): Entries => entries.toSorted(([a], [b]) => (a < b ? -1 : 1));

afterEach(() => {
  delete process.env[NAME];
});

describe('the environment of the child that converts a file', () => {
  it('is the one of ask-marcel-office-sync itself, with each name in the same letters, so a guard of the tests holds there too', async () => {
    process.env[NAME] = 'set after the start';

    const child = createBunSpawn()([process.execPath, '-e', PRINT], '');
    const printed = JSON.parse(await child.stdout) as Entries;

    expect(printed).toContainEqual([NAME, 'set after the start']);
    expect(sorted(printed)).toEqual(sorted(Object.entries(process.env).map(([name, value = '']) => [name, value])));
  }, 60_000);
});
