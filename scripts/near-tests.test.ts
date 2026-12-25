import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { testsReaching } from './near-tests.ts';
import type { Ran } from './scratch-repo.ts';
import { SCRATCH_REPO_MS, inScratchRepo } from './scratch-repo.ts';

const SCRIPT = join(import.meta.dir, 'near-tests.ts');

const listed = (files: Readonly<Record<string, string>>, asked: ReadonlyArray<string>): Ran => {
  const seen: Ran[] = [];
  inScratchRepo((repo) => {
    for (const [path, text] of Object.entries(files)) repo.write(path, text);
    seen.push(repo.run(['bun', 'run', SCRIPT, ...asked]));
  });
  return seen[0] ?? { code: -1, out: '', err: '' };
};

const testsOf = (out: string): ReadonlyArray<ReadonlyArray<string>> =>
  out
    .trim()
    .split('\n')
    .map((line) => line.split(/[\t ]/))
    .map(([file = '', ...tests]) => [file, ...tests.toSorted()]);

describe('the tests that reach a file through imports', () => {
  it(
    'are those that import it, and those that import a file which does, however the import is written',
    () => {
      const ran = listed(
        {
          'src/domain/day.ts': 'export const day = 1;\n',
          'src/domain/day.test.ts': "import { day } from './day.ts';\nday;\n",
          'src/use-cases/week.ts': "export { day } from '../domain/day.ts';\nimport './month.ts';\n",
          // A circle: each of the two imports the other.
          'src/use-cases/month.ts': "import { day } from './week.ts';\nexport const month = day;\n",
          'src/use-cases/month.test.ts': "import { month } from './month';\nmonth;\n",
          'src/main.ts': "#!/usr/bin/env bun\nconst { month } = await import('./use-cases/month.ts');\nmonth;\n",
          'src/main.test.ts': "import './main.ts';\n",
          'src/domain/other.test.ts': "import { it } from 'bun:test';\nit;\n",
        },
        ['src/domain/day.ts', 'src/main.ts']
      );

      expect(ran).toMatchObject({ code: 0, err: '' });
      expect(testsOf(ran.out)).toStrictEqual([
        ['src/domain/day.ts', './src/domain/day.test.ts', './src/main.test.ts', './src/use-cases/month.test.ts'],
        ['src/main.ts', './src/main.test.ts'],
      ]);
    },
    SCRATCH_REPO_MS
  );

  it(
    'are not those that import only a type of it, and a file with none has no line',
    () => {
      const files = {
        'src/domain/day.ts': 'export type Day = number;\nexport const day = 1;\n',
        'src/domain/day.test.ts': "import type { Day } from './day.ts';\nexport const one: Day = 1;\n",
      };

      expect(listed(files, ['src/domain/day.ts', 'src/domain/gone.ts'])).toMatchObject({ code: 0, out: '' });
    },
    SCRATCH_REPO_MS
  );

  it(
    'are not known when one file cannot be read, and the command fails',
    () => {
      const files = { 'src/domain/day.ts': 'export const day = 1;\n', 'src/domain/day.test.ts': "import { day } from './day.ts';\nday;\n", 'src/broken.ts': 'const = ;\n' };

      expect(listed(files, ['src/domain/day.ts'])).toMatchObject({ code: 1, out: '' });
    },
    SCRATCH_REPO_MS
  );

  it('are in the order of their paths, in whatever order the disk gives the files', () => {
    const importers = ['src/b.test.ts', 'src/a.ts', 'src/c.test.ts'];
    const inOrder = ['./src/a.test.ts', './src/b.test.ts', './src/c.test.ts'];

    for (const given of [importers, importers.toReversed()])
      expect(
        testsReaching(
          'src/day.ts',
          new Map([
            ['src/day.ts', given],
            ['src/a.ts', ['src/a.test.ts']],
          ])
        )
      ).toStrictEqual(inOrder);
  });

  it('hold, for the file that steers every run, its own test and those of the whole program', () => {
    const ran = Bun.spawnSync(['bun', 'run', SCRIPT, 'src/use-cases/run-sync.ts'], { cwd: join(import.meta.dir, '..') });

    expect(ran.exitCode).toBe(0);
    expect(testsOf(ran.stdout.toString())[0]).toEqual(expect.arrayContaining(['./src/use-cases/run-sync.test.ts', './src/composition/first-copy.test.ts']));
  });
});
