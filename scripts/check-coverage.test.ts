import { afterAll, describe, expect, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The gate runs `bun test --coverage`. Here a program with the name `bun` stands for it and prints what the test gives it.
const root = mkdtempSync(join(tmpdir(), 'check-coverage-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TABLE = 'src/domain/a.ts | 100.00 | 100.00 |';
// More than a pipe holds, as the output of the whole suite.
const MANY = Array.from({ length: 20_000 }, (_, index) => `(pass) a group > a test with the number ${index} [0.10ms]`);

const SCRIPT = join(import.meta.dir, 'check-coverage.ts');
const text = (lines: ReadonlyArray<string>): string => lines.map((line) => `${line}\n`).join('');
const fakeBun = (name: string, status: number, output: ReadonlyArray<string>, errors: ReadonlyArray<string>): NodeJS.ProcessEnv => {
  const folder = join(root, name);
  mkdirSync(folder);
  writeFileSync(join(folder, 'out'), text(output));
  writeFileSync(join(folder, 'err'), text(errors));
  writeFileSync(join(folder, 'bun'), `#!/bin/sh\ncat '${folder}/out'\ncat '${folder}/err' >&2\nexit ${status}\n`);
  chmodSync(join(folder, 'bun'), 0o755);
  return { ...process.env, PATH: `${folder}:${process.env['PATH'] ?? ''}` };
};

type Ran = { readonly code: number; readonly out: string; readonly err: string };
const gate = async (name: string, status: number, output: ReadonlyArray<string>, errors: ReadonlyArray<string>): Promise<Ran> => {
  const child = Bun.spawn([process.execPath, SCRIPT], { env: fakeBun(name, status, output, errors), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out, err };
};

describe('the coverage gate', () => {
  it('gives the whole output of a red run, and each failure with its reason once more at the end', async () => {
    const wrong = ['error: expect(received).toBe(expected)', '', 'Expected: 1', 'Received: 2', '(fail) a group > a wrong one [1.00ms]'];
    const slow = ['(fail) a group > a slow one [20.00ms]', '  ^ this test timed out after 20ms.'];
    const after = ['error: another reason', '(fail) a group > a second one [2.00ms]'];
    const outside = ['# Unhandled error between tests', '-'.repeat(31), '1 | throw new Error()', 'error: outside', '-'.repeat(31)];
    // As Bun prints them on GitHub, with a line for the page of the run, and the names once more at the end.
    const mark = '::error file=src/a.test.ts,line=1::Expected: 1';
    const again = ['3 tests failed:', wrong.at(-1) ?? '', slow[0] ?? '', after.at(-1) ?? '', '', ' 3 fail'];
    // A test can print a line that looks like the head of that second list.
    const first = [
      '2 tests failed:',
      '::group::src/a.test.ts:',
      ...wrong.slice(0, 4),
      mark,
      ...wrong.slice(4),
      ...slow,
      ...after,
      '::endgroup::',
      '',
      '::group::src/b.test.ts:',
      '',
      ...outside,
    ];
    const errors = [...first, '::endgroup::', ...MANY, '', ...again];
    const { code, out, err } = await gate('red', 1, MANY, errors);

    expect(code).toBe(1);
    // Only yes or no: a red test would print the long text.
    expect([out.includes(MANY.join('\n')), err.startsWith(errors.join('\n'))]).toEqual([true, true]);
    const lines = err.trimEnd().split('\n');
    expect(lines.slice(lines.lastIndexOf(' 3 fail') + 1)).toEqual([
      '',
      'coverage: 4 failed:',
      ...wrong,
      ...slow,
      ...after,
      ...outside,
      '',
      'coverage: `bun test --coverage` exited non-zero; fix test failures first.',
    ]);
  });

  it('gives the end of the output when the run failed with no failed test', async () => {
    const { code, err } = await gate('no-test', 1, [], [...MANY, 'error: a file cannot be loaded', ' 1 error']);

    expect(code).toBe(1);
    const lines = err.split('\n');
    const last = lines.slice(lines.indexOf('coverage: no test failed. The last lines of the output:') + 1);
    expect(last.slice(0, 40)).toEqual([...MANY.slice(-38), 'error: a file cannot be loaded', ' 1 error']);
  });

  it('keeps what a log file holds already when the run writes nothing to one of its two outputs', async () => {
    const logOf = async (name: string, output: ReadonlyArray<string>, errors: ReadonlyArray<string>): Promise<string> => {
      const log = join(root, `${name}.log`);
      const command = ['sh', '-c', '{ echo before; "$1" "$2"; } > "$3" 2>&1', 'sh', process.execPath, SCRIPT, log];
      await Bun.spawn(command, { env: fakeBun(name, 137, output, errors), stdin: 'ignore' }).exited;
      return Bun.file(log).text();
    };

    expect(await logOf('no-errors', ['(pass) x'], [])).toStartWith('before\n(pass) x\n');
    expect(await logOf('no-output', [], ['(pass) x'])).toStartWith('before\n(pass) x\n');
  });

  it('is green with the whole table, and red for a file below its limit, as before', async () => {
    const green = await gate('green', 0, [TABLE], MANY);
    const low = await gate('low', 0, [TABLE, 'src/domain/b.ts | 100.00 | 99.00 | 7'], MANY);

    expect([green.code, green.out.includes('coverage: all files meet their tier gate.'), green.err === `${MANY.join('\n')}\n`]).toEqual([0, true, true]);
    expect([low.code, low.err.includes('src/domain/b.ts  [domain]  lines=99.0%  required=100%')]).toEqual([1, true]);
  });
});
