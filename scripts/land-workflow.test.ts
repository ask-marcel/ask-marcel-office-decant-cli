import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { SCRATCH_REPO_MS } from './scratch-repo';
import { at, steps, workflow } from './workflow-yaml';

// The land workflow holds a write token, so where its code comes from is the whole design (atelier
// references/workflow.md, Landing on green): it runs on workflow_run, which takes the workflow file
// and the checkout from the default branch, so no pull request can change what runs with the token.
// These tests hold that design and the selftest of the script it runs.

const landJob = async (): Promise<unknown> => at(await workflow('land.yml'), 'jobs', 'land');

describe('land workflow', () => {
  it('starts only when the ci workflow completes, never on a pull request event', async () => {
    expect(at(await workflow('land.yml'), 'on')).toEqual({ workflow_run: { workflows: ['ci'], types: ['completed'] } });
  });

  it('lands only after a green ci run of a pull request from this repository, and LAND_ON_GREEN=off stops it', async () => {
    const condition = String(at(await landJob(), 'if'));
    expect(condition).toBe(
      "github.event.workflow_run.event == 'pull_request' && github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.head_repository.full_name == github.repository && vars.LAND_ON_GREEN != 'off' && !startsWith(github.event.workflow_run.head_branch, 'dependabot/')"
    );
  });

  it('checks out the default branch and runs its own landing script, never the pull request', async () => {
    const job = await landJob();
    const checkout = steps(job).find((step) => String(at(step, 'uses')).startsWith('actions/checkout@'));
    expect(checkout).toBeDefined();
    expect(at(checkout, 'with', 'ref')).toBeUndefined();
    expect(steps(job).map((step) => at(step, 'run'))).toContain('bash scripts/land-on-green.sh');
  });

  it('gives write access to the land job alone, the workflow itself reading only', async () => {
    const file = await workflow('land.yml');
    expect(at(file, 'permissions')).toEqual({ contents: 'read' });
    expect(at(file, 'jobs', 'land', 'permissions')).toEqual({ contents: 'write', 'pull-requests': 'write', checks: 'read' });
  });

  it('follows the ci workflow, whose gates job runs again when a draft is marked ready', async () => {
    const ci = await workflow('ci.yml');
    expect(at(ci, 'name')).toBe('ci');
    expect(at(ci, 'jobs', 'gates')).toBeDefined();
    expect(at(ci, 'on', 'pull_request', 'types')).toContain('ready_for_review');
  });

  it('leaves the landing script to land.yml alone, ci.yml running only its selftest', async () => {
    const names = Array.from(new Bun.Glob('*.{yml,yaml}').scanSync(join(import.meta.dir, '..', '.github', 'workflows')));
    const runs = await Promise.all(names.filter((name) => name !== 'land.yml').map(async (name) => ({ name, file: await workflow(name) })));
    const landing = runs.flatMap(({ name, file }) =>
      Object.values(Object(at(file, 'jobs')))
        .flatMap((job) => steps(job).map((step) => String(at(step, 'run'))))
        .filter((run) => run.includes('land-on-green'))
        .map((run) => `${name}: ${run}`)
    );
    expect(landing).toEqual(['ci.yml: bash scripts/land-on-green.sh --selftest']);
  });

  it('runs the landing selftest in ci, so a broken script turns the gates red', async () => {
    expect(steps(at(await workflow('ci.yml'), 'jobs', 'gates')).map((step) => at(step, 'run'))).toContain('bash scripts/land-on-green.sh --selftest');
  });
});

describe('land-on-green.sh', () => {
  // The selftest spawns many processes: more than the 5 seconds Bun gives on a busy machine.
  it(
    'lands a green pull request and skips a draft, refusing a red, running or stale one',
    () => {
      const ran = Bun.spawnSync(['bash', join(import.meta.dir, 'land-on-green.sh'), '--selftest']);
      expect(ran.stdout.toString()).toContain('land-on-green: selftest passed');
      expect(ran.exitCode).toBe(0);
    },
    SCRATCH_REPO_MS
  );
});
