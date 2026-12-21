import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { inScratchRepo, SCRATCH_REPO_MS, SCRIPTS } from './scratch-repo';
import { at, steps, workflow } from './workflow-yaml';

// Rule 23 in CI: `git commit --no-verify` walks past the commit-msg hook, so the gates job re-runs
// the hook's grammar over every commit the push or the pull request adds.

const GATE = join(SCRIPTS, 'check-commit-messages.sh');
const HOOK = join(SCRIPTS, '..', '.githooks', 'commit-msg');

describe('commit message gate', () => {
  it(
    'a pushed range holding a commit message that is not Conventional fails and names that commit',
    () => {
      inScratchRepo((repo) => {
        const base = repo.commit('chore: start');
        repo.commit('feat(sync): read a new source');
        repo.commit('Updated some stuff.');
        const ran = repo.run(['bash', GATE, `${base}..HEAD`], { COMMIT_MSG_HOOK: HOOK });
        expect(ran.code).toBe(1);
        expect(ran.err).toContain('Updated some stuff.');
        expect(ran.err).not.toContain('read a new source');
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'a pushed range of Conventional commit messages passes',
    () => {
      inScratchRepo((repo) => {
        const base = repo.commit('chore: start');
        repo.commit('feat(sync): read a new source');
        repo.commit('fix(mail)!: keep the quoted part of a reply');
        const ran = repo.run(['bash', GATE, `${base}..HEAD`], { COMMIT_MSG_HOOK: HOOK });
        expect(ran.out).toContain('2 checked, all Conventional');
        expect(ran.code).toBe(0);
      });
    },
    SCRATCH_REPO_MS
  );

  it('the gates job checks the messages straight after the checkout, before the install', async () => {
    const runs = steps(at(await workflow('ci.yml'), 'jobs', 'gates')).map((step) => at(step, 'run') ?? at(step, 'uses'));
    expect(runs.indexOf('bash scripts/check-commit-messages.sh')).toBe(runs.indexOf('actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1') + 1);
  });
});
