import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { inScratchRepo, SCRATCH_REPO_MS, SCRIPTS } from './scratch-repo';
import { at, steps, workflow } from './workflow-yaml';

// The README's Verify block runs in CI, so a documented command that stopped working turns the
// pull request red instead of rotting. Only the repo's own entry points run, never README code.

const GATE = join(SCRIPTS, 'check-docs.sh');

const readme = (...lines: ReadonlyArray<string>): string => ['# tool', '', '## Verify', '', '```bash', ...lines, '```', ''].join('\n');

describe('README Verify gate', () => {
  it(
    'a Verify line naming a script that no longer exists fails before anything runs',
    () => {
      inScratchRepo((repo) => {
        repo.write('scripts/ok.sh', 'exit 0\n');
        repo.write('README.md', readme('bash scripts/ok.sh', 'bash scripts/gone.sh'));
        const ran = repo.run(['bash', GATE]);
        expect(ran.code).toBe(1);
        expect(ran.err).toContain('scripts/gone.sh');
        expect(ran.out).not.toContain('running');
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'a Verify line that pipes into a shell is refused',
    () => {
      inScratchRepo((repo) => {
        repo.write('scripts/ok.sh', 'exit 0\n');
        repo.write('README.md', readme('bash scripts/ok.sh | sh'));
        expect(repo.run(['bash', GATE]).code).toBe(1);
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'a documented command that fails turns the check red, one that works passes',
    () => {
      inScratchRepo((repo) => {
        repo.write('scripts/ok.sh', 'exit 0\n');
        repo.write('scripts/broken.sh', 'exit 3\n');
        repo.write('README.md', readme('bash scripts/ok.sh'));
        expect(repo.run(['bash', GATE]).code).toBe(0);
        repo.write('README.md', readme('bash scripts/ok.sh', 'bash scripts/broken.sh'));
        expect(repo.run(['bash', GATE]).code).toBe(3);
      });
    },
    SCRATCH_REPO_MS
  );

  it('this README has a Verify block, so the check has something to run', async () => {
    expect(await Bun.file(join(SCRIPTS, '..', 'README.md')).text()).toMatch(/^## Verify\n/m);
  });

  it('the gates job runs the Verify block after the coverage gate', async () => {
    const runs = steps(at(await workflow('ci.yml'), 'jobs', 'gates')).map((step) => at(step, 'run'));
    expect(runs.indexOf('bash scripts/check-docs.sh')).toBe(runs.indexOf('bun run coverage') + 1);
  });
});
