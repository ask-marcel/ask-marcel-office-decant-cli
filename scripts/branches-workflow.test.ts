import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { SCRATCH_REPO_MS } from './scratch-repo';
import { at, steps, workflow } from './workflow-yaml';

// The branch watchdog of hard rule 38 (atelier references/workflow.md, Branch lifecycle): every
// morning it fails on a branch left on the remote after it landed or more than a day old, and on a
// host that differs from scripts/host-ruleset.json. Not a merge gate: it runs on a schedule.

const branchesJob = async (): Promise<unknown> => at(await workflow('branches.yml'), 'jobs', 'branches');

describe('branches workflow', () => {
  it('runs each morning and on demand, never on a push or a pull request', async () => {
    expect(at(await workflow('branches.yml'), 'on')).toEqual({ schedule: [{ cron: '30 6 * * *' }], workflow_dispatch: null });
  });

  it('reads every branch with its history, so a rebased branch counts as landed by its content', async () => {
    const checkout = steps(await branchesJob()).find((step) => String(at(step, 'uses')).startsWith('actions/checkout@'));
    expect(at(checkout, 'with', 'fetch-depth')).toBe(0);
  });

  it('checks the branches, then the host against the ruleset file even when a branch is stale', async () => {
    const all = steps(await branchesJob());
    expect(all.map((step) => at(step, 'run'))).toContain('bash scripts/check-branches.sh');
    const host = all.find((step) => at(step, 'run') === 'python3 scripts/check-host.py');
    expect(at(host, 'if')).toBe('${{ !cancelled() }}');
    expect(at(host, 'env', 'RULESET')).toBe('scripts/host-ruleset.json');
  });

  it('only reads the repository', async () => {
    const file = await workflow('branches.yml');
    expect(at(file, 'permissions')).toEqual({ contents: 'read' });
    expect(at(file, 'jobs', 'branches', 'permissions')).toBeUndefined();
  });

  it('runs the branch check selftest in ci, so a broken watchdog turns the gates red', async () => {
    expect(steps(at(await workflow('ci.yml'), 'jobs', 'gates')).map((step) => at(step, 'run'))).toContain('bash scripts/check-branches.sh --selftest');
  });
});

describe('check-branches.sh', () => {
  // The selftest builds repositories and reruns itself once: more than the 5 seconds Bun gives on a busy machine.
  it(
    'fails on a landed or day-old branch and passes a fresh one',
    () => {
      const ran = Bun.spawnSync(['bash', join(import.meta.dir, 'check-branches.sh'), '--selftest']);
      expect(ran.stdout.toString()).toContain('selftest OK');
      expect(ran.exitCode).toBe(0);
    },
    SCRATCH_REPO_MS
  );
});
