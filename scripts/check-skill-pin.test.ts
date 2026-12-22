import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { SCRATCH_REPO_MS } from './scratch-repo';

describe('check-skill-pin.sh', () => {
  it(
    'rejects a stale vendored copy, accepts a current one, and leaves a repository named by GIT_DIR alone',
    () => {
      const ran = Bun.spawnSync(['bash', join(import.meta.dir, 'check-skill-pin.sh'), '--selftest']);
      expect(ran.stdout.toString()).toContain('leaves a repository named by GIT_DIR alone');
      expect(ran.exitCode).toBe(0);
    },
    SCRATCH_REPO_MS
  );
});
