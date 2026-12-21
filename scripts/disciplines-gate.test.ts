import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { inScratchRepo, SCRATCH_REPO_MS, SCRIPTS } from './scratch-repo';
import { at, steps, workflow } from './workflow-yaml';

// check-disciplines.sh runs the three core tripwires in one step (rules 27, 29, 30), every one of
// them even after one fails, so a change shows all its findings at once.

const GATE = join(SCRIPTS, 'check-disciplines.sh');

describe('discipline tripwires', () => {
  it(
    'a hard delete in application code fails for rule 30',
    () => {
      inScratchRepo((repo) => {
        repo.write('src/infra/store.ts', "export const forget = (db, id) => db.delete('notes', id);\n");
        const ran = repo.run(['bash', GATE, '--all']);
        expect(ran.code).toBe(1);
        expect(ran.err).toContain('rule 30');
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'a tree with a missing deadline and a hard delete reports both',
    () => {
      inScratchRepo((repo) => {
        repo.write('src/infra/store.ts', "export const forget = (db, id) => db.delete('notes', id);\n");
        repo.write('src/infra/feed.ts', 'export const read = (url) => fetch(url);\n');
        const ran = repo.run(['bash', GATE, '--all']);
        expect(ran.code).toBe(1);
        expect(ran.err).toContain('rule 29');
        expect(ran.err).toContain('rule 30');
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'a tree that keeps the three disciplines passes',
    () => {
      inScratchRepo((repo) => {
        repo.write('src/infra/store.ts', "export const forget = (db, id) => db.update('notes', id, { deletedAt: Date.now() });\n");
        expect(repo.run(['bash', GATE, '--all']).code).toBe(0);
      });
    },
    SCRATCH_REPO_MS
  );

  it('the gates job runs the tripwires on the whole tree right after the identity check', async () => {
    const runs = steps(at(await workflow('ci.yml'), 'jobs', 'gates')).map((step) => at(step, 'run'));
    expect(runs.indexOf('bash scripts/check-disciplines.sh --all')).toBe(runs.indexOf('bash scripts/check-identity.sh --all') + 1);
  });
});
