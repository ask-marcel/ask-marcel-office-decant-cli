import { describe, expect, it } from 'bun:test';
import { at, steps, workflow } from './workflow-yaml';

// The dependency advisory watchdog (atelier references/workflow.md, Dependency CVE scanning): a new
// advisory in a dependency nobody touched shows up only on a schedule, so it runs each day, and on a
// pull request only when that pull request changes the dependency tree.

describe('audit workflow', () => {
  it('runs each day, and on a pull request that changes a manifest, the lockfile or a vendored package', async () => {
    expect(at(await workflow('audit.yml'), 'on')).toEqual({
      schedule: [{ cron: '0 6 * * *' }],
      pull_request: { paths: ['**/package.json', 'bun.lock', 'vendor/**'] },
    });
  });

  it('fails on a high or critical advisory, on the locked tree, reading only', async () => {
    const file = await workflow('audit.yml');
    const runs = steps(at(file, 'jobs', 'audit')).map((step) => at(step, 'run'));
    expect(runs).toContain('bun install --frozen-lockfile');
    expect(runs).toContain('bun audit --audit-level=high');
    expect(at(file, 'permissions')).toEqual({ contents: 'read' });
  });

  // On the schedule only: the standard moves without a change here, so on a pull request that raises a
  // dependency the check would be red for a reason that is not in the pull request, and would hold it.
  it('fails each day when the vendored standard falls behind the repository it was copied from, and never on a pull request', async () => {
    const pin = steps(at(await workflow('audit.yml'), 'jobs', 'audit')).find((step) => at(step, 'run') === 'bash scripts/check-skill-pin.sh');
    expect(at(pin, 'env')).toEqual({ SKILL_PIN_UPSTREAM: 'https://github.com/vdelacou/atelier' });
    expect(at(pin, 'if')).toBe("${{ !cancelled() && github.event_name == 'schedule' }}");
  });
});
