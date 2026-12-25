import { describe, expect, it } from 'bun:test';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ScratchRepo } from './scratch-repo.ts';
import { SCRATCH_REPO_MS, inScratchRepo } from './scratch-repo.ts';

// A mutant can fill the memory of the computer in a loop that never ends. One process is killed then, and not the computer.

const SANDBOX = '.stryker-tmp/sandbox-1';

// Fills its memory as such a loop does. It ends by itself, and well, at 700 MB: without the limit it is no danger, and
// the mutant lives.
const FILL = 'const all = []; while (process.memoryUsage.rss() < 700e6) { all.push(new Uint8Array(1e6).fill(1)); await Bun.sleep(1); }';

// `bun test` writes down the mutant and its files, and fills its memory when a line of FILLS is `<mutant> <files>`.
const BUN = [
  '#!/usr/bin/env bash',
  'if [ "$1" = run ]; then shift; exec "$REAL_BUN" run "$@"; fi',
  'shift; files=$*; ran="${__STRYKER_ACTIVE_MUTANT__:-none} ${files%% --*}"',
  'echo "$ran" >> "$CALLS"',
  'if [ "${WAITS:-}" = "$ran" ]; then echo $$ > "$WAITER"; exec sleep 20; fi',
  'if grep -qxF -- "$ran" <<<"${FILLS:-}"; then exec "$REAL_BUN" -e "$FILL"; fi',
  '[ "${FAILS:-}" != "$ran" ]',
  '',
].join('\n');

const NEAR = './src/a.test.ts';
const KILLED = 'run-mutant: the tests were killed, as this script does when they hold more than 300 MB of memory';

type Mutant = { readonly code: number; readonly calls: ReadonlyArray<string>; readonly out: string };
type Sandbox = { readonly repo: ScratchRepo; readonly env: Readonly<Record<string, string>>; readonly run: (number: string, env?: Readonly<Record<string, string>>) => Mutant };

const inSandbox = (scenario: (sandbox: Sandbox) => void): void =>
  inScratchRepo((repo) => {
    repo.write(`${SANDBOX}/src/a.ts`, 'export const a = stryMutAct_9fa48("1") ? 0 : 1;\n');
    repo.write(`${SANDBOX}/src/a.test.ts`, "import { a } from './a.ts';\na;\n");
    repo.write('bin/bun', BUN);
    chmodSync(join(repo.dir, 'bin', 'bun'), 0o755);
    mkdirSync(join(repo.dir, 'scripts'));
    for (const name of ['near-tests.ts', 'run-mutant.sh']) repo.run(['cp', join(import.meta.dir, name), `scripts/${name}`]);
    const PATH = `${join(repo.dir, 'bin')}:${process.env['PATH'] ?? ''}`;
    const base = { PATH, REAL_BUN: process.execPath, CALLS: join(repo.dir, 'calls'), WAITER: join(repo.dir, 'waiter'), FILL, MUTANT_MEMORY_MB: '300' };
    scenario({
      repo,
      env: base,
      run: (number, env = {}) => {
        repo.write('calls', '');
        const { code, out } = repo.run(['bash', '-c', `cd ${SANDBOX} && bash ../../scripts/run-mutant.sh`], { ...base, __STRYKER_ACTIVE_MUTANT__: number, ...env });
        return { code, out, calls: repo.run(['cat', 'calls']).out.trim().split('\n') };
      },
    });
  });

describe('the memory of the tests that Stryker runs for a mutant', () => {
  it(
    'has a limit: tests that fill it are killed and fail, those that reach the file and all of src',
    () => {
      inSandbox(({ run }) => {
        expect(run('')).toEqual({ code: 0, calls: [`none ${NEAR}`, 'none src'], out: '' });

        const near = run('1', { FILLS: `1 ${NEAR}` });
        expect(near).toMatchObject({ code: 1, calls: [`1 ${NEAR}`] });
        expect(near.out).toContain(KILLED);
        const all = run('1', { FILLS: '1 src' });
        expect(all).toMatchObject({ code: 137, calls: [`1 ${NEAR}`, '1 src'] });
        expect(all.out).toContain(KILLED);
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'does not change the answer of tests that stay under it',
    () => {
      inSandbox(({ run }) => {
        run('');
        expect(run('1')).toEqual({ code: 0, calls: [`1 ${NEAR}`, '1 src'], out: '' });
        expect(run('1', { FAILS: '1 src' })).toEqual({ code: 1, calls: [`1 ${NEAR}`, '1 src'], out: '' });
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'stops the first run too, so Stryker stops',
    () => {
      inSandbox(({ run }) => {
        const ran = run('', { FILLS: 'none src' });
        expect(ran.code).toBe(137);
        expect(ran.out).toContain(KILLED);
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'has no limit where ps does not tell it, and the script says so',
    () => {
      inSandbox(({ repo, run }) => {
        repo.write('bin/ps', '#!/usr/bin/env bash\necho "ps: unknown option -- o" >&2\nexit 1\n');
        chmodSync(join(repo.dir, 'bin', 'ps'), 0o755);
        run('');

        const lives = run('1', { FILLS: '1 src' });
        expect(lives).toMatchObject({ code: 0, calls: [`1 ${NEAR}`, '1 src'] });
        expect(lives.out).toContain('the tests run with no memory limit');
        expect(run('1', { FAILS: '1 src' }).code).toBe(1);
      });
    },
    SCRATCH_REPO_MS
  );

  // `set -m` gives the script a process group of its own, as a terminal does.
  it(
    'is watched without holding the tests back from Ctrl-C: they end with the script',
    () => {
      inSandbox(({ repo, env }) => {
        const story = [
          `set -m; cd ${SANDBOX}; bash ../../scripts/run-mutant.sh & group=$!`,
          'for _ in {1..200}; do [ -s "$WAITER" ] && break; sleep 0.05; done',
          'read -r tests < "$WAITER"; kill -INT -- "-$group"',
          'for _ in {1..100}; do kill -0 "$tests" 2>/dev/null || { echo gone; exit; }; sleep 0.05; done',
          'kill -9 "$tests"; echo "still there"',
        ].join('\n');

        expect(repo.run(['bash', '-c', story], { ...env, __STRYKER_ACTIVE_MUTANT__: '1', WAITS: '1 src' }).out).toBe('gone\n');
      });
    },
    SCRATCH_REPO_MS
  );
});
