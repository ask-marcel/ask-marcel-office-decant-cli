import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { at, steps, workflow } from './workflow-yaml';

// How ci.yml mutates the changed files in parallel jobs and still gives one answer. The branch rule
// requires the check `gates` and nothing else, so that check has to be red for each way in which a
// piece did not measure its files.

const ci = (): Promise<unknown> => workflow('ci.yml');
const jobsOf = (file: unknown): ReadonlyArray<readonly [string, unknown]> => Object.entries(Object(at(file, 'jobs')));

const verdictOf = (results: Readonly<Record<string, string>>): number =>
  Bun.spawnSync(['bash', join(import.meta.dir, 'ci-verdict.sh')], { env: { PATH: process.env['PATH'] ?? '', ...results } }).exitCode;

const GREEN = { CHECKS: 'success', PLAN: 'success', PIECES: '8', MUTATION: 'success' };

describe('the check that the branch rule requires', () => {
  it('is one job of ci.yml, always run, that needs the checks, the plan and the pieces', async () => {
    const required = at(await Bun.file(join(import.meta.dir, 'host-ruleset.json')).json(), 'rules');
    const contexts = JSON.stringify(required).match(/"context":"[^"]+"/g);
    const shown = jobsOf(await ci()).filter(([id, job]) => (at(job, 'name') ?? id) === 'gates');

    expect(contexts).toStrictEqual(['"context":"gates"']);
    expect(shown.map(([id]) => id)).toStrictEqual(['verdict']);
    const verdict = shown[0]?.[1];
    expect(at(verdict, 'needs')).toStrictEqual(['gates', 'mutation-plan', 'mutation']);
    expect(at(verdict, 'if')).toBe('always()');
    expect(at(verdict, 'env')).toStrictEqual({
      CHECKS: '${{ needs.gates.result }}',
      PLAN: '${{ needs.mutation-plan.result }}',
      PIECES: '${{ needs.mutation-plan.outputs.count }}',
      MUTATION: '${{ needs.mutation.result }}',
    });
    expect(steps(verdict).map((step) => at(step, 'run'))).toContain('bash scripts/ci-verdict.sh');
  });

  it('is green when all succeeded, and when there was no file to mutate', () => {
    expect(verdictOf(GREEN)).toBe(0);
    expect(verdictOf({ ...GREEN, PIECES: '0', MUTATION: 'skipped' })).toBe(0);
  });

  it('is red for a job that failed, was cancelled, was skipped or gave nothing', () => {
    const bad = ['failure', 'cancelled', 'skipped', ''];
    const reds = [
      ...['CHECKS', 'PLAN', 'MUTATION'].flatMap((job) => bad.map((result) => ({ ...GREEN, [job]: result }))),
      ...['CHECKS', 'PLAN'].flatMap((job) => bad.map((result) => ({ ...GREEN, PIECES: '0', MUTATION: 'skipped', [job]: result }))),
      ...['failure', 'cancelled', ''].map((result) => ({ ...GREEN, PIECES: '0', MUTATION: result })),
      { ...GREEN, PIECES: '' },
      { ...GREEN, PIECES: '0' },
      { ...GREEN, PIECES: '', MUTATION: 'skipped' },
      { ...GREEN, PIECES: 'many' },
      {},
    ];

    expect(reds.filter((results) => verdictOf(results) === 0)).toStrictEqual([]);
  });

  it('no job and no step of ci.yml may fail without turning its result red', async () => {
    expect(JSON.stringify(await ci())).not.toContain('continue-on-error');
  });
});

describe('the mutation jobs of ci.yml', () => {
  it('take their matrix from the plan and each its own files, and one that fails stops no other', async () => {
    const job = at(await ci(), 'jobs', 'mutation');

    expect(at(job, 'needs')).toBe('mutation-plan');
    expect(at(job, 'if')).toBe("needs.mutation-plan.outputs.count != '0'");
    expect(at(job, 'strategy')).toStrictEqual({ 'fail-fast': false, matrix: { include: '${{ fromJSON(needs.mutation-plan.outputs.pieces) }}' } });
    expect(at(job, 'env', 'MUTATE_FILES')).toBe('${{ matrix.files }}');
    expect(String(at(steps(job).at(-1), 'run'))).toContain('| bun run scripts/mutate-lines.ts\n');
  });

  it('do not hold up the other gates, and the plan reads the whole history', async () => {
    const file = await ci();
    const checkout = steps(at(file, 'jobs', 'mutation-plan'))[0];

    expect(at(file, 'jobs', 'gates', 'needs')).toBeUndefined();
    expect(at(checkout, 'with', 'fetch-depth')).toBe(0);
    expect(String(at(steps(at(file, 'jobs', 'mutation-plan')).at(-1), 'run'))).toContain('set -euo pipefail\nbash scripts/mutate-changed.sh --lines >');
  });
});
