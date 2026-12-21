import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { inScratchRepo, SCRATCH_REPO_MS, SCRIPTS } from './scratch-repo';
import { at, steps, workflow } from './workflow-yaml';

// The CI mirror of the commit-size hook, and rule 38: each commit a push or a pull request adds
// holds 10 files and 300 lines at most, and none of them is a merge commit.

const GATE = join(SCRIPTS, 'check-commit-range.sh');

describe('commit range gate', () => {
  it(
    'a branch that merged main into itself fails for rule 38',
    () => {
      inScratchRepo((repo) => {
        const base = repo.commit('chore: start');
        repo.git(['checkout', '-q', '-b', 'feature']);
        repo.write('feature.md', 'feature\n');
        repo.commit('feat: a small change');
        repo.git(['checkout', '-q', 'main']);
        repo.write('main.md', 'main\n');
        repo.commit('fix: a change on main');
        repo.git(['checkout', '-q', 'feature']);
        repo.git(['merge', '-q', '--no-ff', 'main', '-m', "Merge branch 'main' into feature"]);
        const ran = repo.run(['bash', GATE, base]);
        expect(ran.code).toBe(1);
        expect(ran.err).toContain('MERGE COMMIT');
        expect(ran.err).toContain('rule 38');
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'a commit of more than 300 lines fails, a small one passes',
    () => {
      inScratchRepo((repo) => {
        const base = repo.commit('chore: start');
        repo.write('small.md', 'one line\n');
        repo.commit('docs: a small change');
        expect(repo.run(['bash', GATE, base]).code).toBe(0);
        repo.write('big.md', 'line\n'.repeat(301));
        repo.commit('docs: a change too big to review');
        const ran = repo.run(['bash', GATE, base]);
        expect(ran.code).toBe(1);
        expect(ran.err).toContain('COMMIT TOO BIG');
      });
    },
    SCRATCH_REPO_MS
  );

  it('the gates job runs the shipped selftest, then the range, straight after the message check', async () => {
    const runs = steps(at(await workflow('ci.yml'), 'jobs', 'gates')).map((step) => at(step, 'run') ?? at(step, 'uses'));
    const messages = runs.indexOf('bash scripts/check-commit-messages.sh');
    expect(runs.slice(messages + 1, messages + 3)).toEqual(['bash scripts/check-commit-range.sh --selftest', 'bash scripts/check-commit-range.sh']);
  });
});
