import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { inScratchRepo, SCRATCH_REPO_MS, SCRIPTS } from './scratch-repo';
import { at, steps, workflow } from './workflow-yaml';

// Rule 26: a name belongs in commit metadata, never in a tracked file. The gate blocks in a public
// repository and only warns in a private one. The author below is made up.

const GATE = join(SCRIPTS, 'check-identity.sh');
const AUTHOR = 'Ada Fixture <ada.fixture@example.invalid>';

describe('identity gate', () => {
  it(
    'a tracked file naming an author of the history fails the whole-tree check of a public repository',
    () => {
      inScratchRepo((repo) => {
        repo.write('notes.md', 'Reviewed by Ada Fixture.\n');
        repo.commit('docs: add the notes', AUTHOR);
        const ran = repo.run(['bash', GATE, '--all'], { REPO_VISIBILITY: 'public' });
        expect(ran.code).toBe(1);
        expect(ran.err).toContain('notes.md:1:');
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'the same file in a private repository is a warning that names the file',
    () => {
      inScratchRepo((repo) => {
        repo.write('notes.md', 'Reviewed by Fixture Ada.\n');
        repo.commit('docs: add the notes', AUTHOR);
        const ran = repo.run(['bash', GATE, '--all'], { REPO_VISIBILITY: 'private' });
        expect(ran.code).toBe(0);
        expect(ran.err).toContain('warning');
        expect(ran.err).toContain('notes.md:1:');
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'a tree that names nobody passes',
    () => {
      inScratchRepo((repo) => {
        repo.write('notes.md', 'Reviewed by the maintainer.\n');
        repo.commit('docs: add the notes', AUTHOR);
        const ran = repo.run(['bash', GATE, '--all'], { REPO_VISIBILITY: 'public' });
        expect(ran.out).toContain('check-identity: ok (--all)');
        expect(ran.code).toBe(0);
      });
    },
    SCRATCH_REPO_MS
  );

  it('the gates job checks the whole tree after the secret scan, with the host telling public from private', async () => {
    const gates = steps(at(await workflow('ci.yml'), 'jobs', 'gates'));
    const runs = gates.map((step) => at(step, 'run'));
    const identity = runs.indexOf('bash scripts/check-identity.sh --all');
    expect(runs[identity - 1]).toBe('gitleaks detect --redact --no-banner');
    expect(at(gates[identity], 'env', 'REPO_VISIBILITY')).toBe("${{ github.event.repository.private && 'private' || 'public' }}");
  });
});
