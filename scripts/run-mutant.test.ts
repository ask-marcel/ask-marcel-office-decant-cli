import { describe, expect, it } from 'bun:test';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ScratchRepo } from './scratch-repo.ts';
import { SCRATCH_REPO_MS, inScratchRepo } from './scratch-repo.ts';

// A mutant lives only when all of src passed, so each case looks at the tests that ran and at the answer.
// Stryker is not here: a folder as deep as its sandbox holds two files with the numbers of mutants in them.

const SANDBOX = '.stryker-tmp/sandbox-1';
const OPTIONS = '--preload ./src/test-helpers/no-token-preload.ts --bail --timeout 600000';
const REACH_A = './src/domain/a.test.ts';
const REACH_B = './src/domain/b.test.ts';

const FILES: Readonly<Record<string, string>> = {
  'src/domain/a.ts': 'export const a = stryMutAct_9fa48("1") ? 0 : stryMutAct_9fa48("12") ? 2 : 1;\n',
  'src/domain/a.test.ts': "import { a } from './a.ts';\na;\n",
  'src/domain/b.ts': 'export const b = stryMutAct_9fa48("2") ? 0 : 1;\n',
  'src/domain/b.test.ts': "import { b } from './b.ts';\nb;\n",
  'src/domain/alone.ts': 'export const alone = stryMutAct_9fa48("3") ? 0 : 1;\n',
};

// `bun run` is the real one. `bun test` writes down its files and the mutant, and fails when a line of FAILS is
// `<mutant> <files>`; with no mutant the line begins with `none`.
const BUN = [
  '#!/usr/bin/env bash',
  'if [ "$1" = run ]; then [ "${LIST:-}" != fails ] || exit 1; shift; exec "$REAL_BUN" run "$@"; fi',
  'shift; files=$*; ran="${__STRYKER_ACTIVE_MUTANT__:-none} ${files%% --*}"',
  'echo "$ran |${files#"${files%% --*}"}" >> "$CALLS"',
  '[ -z "${LOUD:-}" ] || { head -c 1200000 /dev/zero | tr "\\0" x; echo; echo "the end of $ran"; }',
  '! grep -qxF -- "$ran" <<<"${FAILS:-}"',
  '',
].join('\n');

type Mutant = { readonly code: number; readonly calls: ReadonlyArray<string> };
type Sandbox = { readonly repo: ScratchRepo; readonly run: (number?: string, env?: Readonly<Record<string, string>>) => Mutant };

const inSandbox = (scenario: (sandbox: Sandbox) => void, files = FILES): void =>
  inScratchRepo((repo) => {
    for (const [path, text] of Object.entries(files)) repo.write(`${SANDBOX}/${path}`, text);
    repo.write('bin/bun', BUN);
    chmodSync(join(repo.dir, 'bin', 'bun'), 0o755);
    mkdirSync(join(repo.dir, 'scripts'));
    for (const name of ['near-tests.ts', 'run-mutant.sh']) repo.run(['cp', join(import.meta.dir, name), `scripts/${name}`]);
    const calls = join(repo.dir, 'calls');
    const base = {
      PATH: `${join(repo.dir, 'bin')}:${process.env['PATH'] ?? ''}`,
      REAL_PATH: process.env['PATH'] ?? '',
      REAL_BUN: process.execPath,
      CALLS: calls,
      __STRYKER_ACTIVE_MUTANT__: '',
    };
    scenario({
      repo,
      run: (number = '', env = {}) => {
        repo.write('calls', '');
        const { code } = repo.run(['bash', '-c', `cd ${SANDBOX} && bash ../../scripts/run-mutant.sh > ../../printed 2>&1`], { ...base, __STRYKER_ACTIVE_MUTANT__: number, ...env });
        const lines = repo.run(['cat', 'calls']).out.trim().split('\n');
        expect(lines.every((line) => line.endsWith(`| ${OPTIONS}`))).toBe(true);
        return { code, calls: lines.map((line) => line.slice(0, line.indexOf(' |'))) };
      },
    });
  });

describe('the tests that Stryker runs for a mutant', () => {
  it(
    'are first those that reach its file, and all of src only when these pass',
    () => {
      inSandbox(({ run }) => {
        expect(run()).toEqual({ code: 0, calls: [`none ${REACH_A}`, `none ${REACH_B}`, 'none src'] });

        expect(run('1', { FAILS: `1 ${REACH_A}` })).toEqual({ code: 1, calls: [`1 ${REACH_A}`] });
        expect(run('2', { FAILS: '2 src' })).toEqual({ code: 1, calls: [`2 ${REACH_B}`, '2 src'] });
        expect(run('12')).toEqual({ code: 0, calls: [`12 ${REACH_A}`, '12 src'] });
      });
    },
    SCRATCH_REPO_MS
  );

  // A disk gives the files of a folder in its own order, and so does grep.
  it(
    'are tried in the order of the paths, in whatever order the disk gives the files',
    () => {
      inSandbox(({ repo, run }) => {
        for (const order of ['sort', 'sort -r']) {
          repo.write('bin/grep', `#!/usr/bin/env bash\nset -o pipefail\nPATH="$REAL_PATH" grep "$@" | ${order}\n`);
          chmodSync(join(repo.dir, 'bin', 'grep'), 0o755);

          expect(run()).toEqual({ code: 0, calls: [`none ${REACH_A}`, `none ${REACH_B}`, 'none src'] });
        }
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'are all of src when no test reaches the file, when no file or two files hold the number, and when no list was made',
    () => {
      inSandbox(({ repo, run }) => {
        expect(run('1')).toEqual({ code: 0, calls: ['1 src'] });

        run();
        expect(run('3')).toEqual({ code: 0, calls: ['3 src'] });
        expect(run('99', { FAILS: '99 src' })).toEqual({ code: 1, calls: ['99 src'] });
        repo.write(`${SANDBOX}/src/domain/twin.ts`, 'stryMutAct_9fa48("1");\n');
        expect(run('1')).toEqual({ code: 0, calls: ['1 src'] });
        expect(run('2').calls).toHaveLength(2);
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'are all of src when the list cannot be made, and an older list is gone then',
    () => {
      inSandbox(({ run }) => {
        run();
        expect(run('', { LIST: 'fails' })).toEqual({ code: 0, calls: ['none src'] });
        expect(run('1')).toEqual({ code: 0, calls: ['1 src'] });
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'are all of src when those that reach the file do not pass without a mutant, which are tried two times',
    () => {
      inSandbox(({ run }) => {
        expect(run('', { FAILS: `none ${REACH_A}` })).toEqual({ code: 0, calls: [`none ${REACH_A}`, `none ${REACH_A}`, `none ${REACH_B}`, 'none src'] });
        expect(run('1')).toEqual({ code: 0, calls: ['1 src'] });
        expect(run('2').calls).toEqual([`2 ${REACH_B}`, '2 src']);
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'fail the first run when all of src fails without a mutant, so Stryker stops',
    () => {
      inSandbox(({ run }) => expect(run('', { FAILS: 'none src' }).code).toBe(1));
    },
    SCRATCH_REPO_MS
  );

  // Stryker stops a command that prints more than 1 MiB, and counts the mutant as killed.
  it(
    'print only their end, whatever each of them prints, so a mutant that all of them let live is not lost',
    () => {
      inSandbox(({ repo, run }) => {
        const printed = (): string => repo.run(['cat', 'printed']).out;

        expect(run('', { LOUD: 'yes' })).toMatchObject({ code: 0, calls: { length: 3 } });
        expect(printed().length).toBeLessThan(250_000);
        expect(run('1', { LOUD: 'yes' })).toMatchObject({ code: 0, calls: { length: 2 } });
        expect(printed().length).toBeLessThan(250_000);
        expect(run('1', { LOUD: 'yes', FAILS: `1 ${REACH_A}` })).toMatchObject({ code: 1, calls: { length: 1 } });
        expect(printed()).toEndWith(`the end of 1 ${REACH_A}\n`);
      });
    },
    SCRATCH_REPO_MS
  );

  it('are run by the command of stryker.conf.json', async () => {
    const config: unknown = await Bun.file(join(import.meta.dir, '..', 'stryker.conf.json')).json();

    expect(config).toMatchObject({ testRunner: 'command', commandRunner: { command: 'bash ../../scripts/run-mutant.sh' }, tempDirName: '.stryker-tmp' });
  });
});
