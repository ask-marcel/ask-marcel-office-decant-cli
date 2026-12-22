import { describe, expect, it } from 'bun:test';
import { chmodSync, copyFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { SCRATCH_REPO_MS, SCRIPTS, inScratchRepo } from './scratch-repo';
import type { Ran, ScratchRepo } from './scratch-repo';

// A skill that git wrote as a text file is loaded by no agent, and nothing says so. The real hook
// runs in each scenario; its gates, and the tools they start, are stubs that pass.

const GATES = ['check-commit-size.sh', 'check-package-json.sh', 'check-identity.sh', 'check-disciplines.sh'];

const TOOLS = ['bun', 'gitleaks'];

const LINKS = 'check-skill-links.sh';

const withHook = (repo: ScratchRepo): void => {
  for (const gate of GATES) repo.write(`scripts/${gate}`, 'exit 0\n');
  copyFileSync(join(SCRIPTS, LINKS), join(repo.dir, 'scripts', LINKS));
  for (const tool of TOOLS) {
    repo.write(`bin/${tool}`, '#!/usr/bin/env bash\nexit 0\n');
    chmodSync(join(repo.dir, 'bin', tool), 0o755);
  }
  repo.write('.githooks/pre-commit', '');
  copyFileSync(join(SCRIPTS, '..', '.githooks', 'pre-commit'), join(repo.dir, '.githooks', 'pre-commit'));
};

const hook = (repo: ScratchRepo): Ran => repo.run(['bash', '.githooks/pre-commit'], { PATH: [join(repo.dir, 'bin'), process.env['PATH'] ?? ''].join(delimiter) });

describe('a commit in a clone whose skills are links', () => {
  it(
    'goes on, with a warning that names each skill git wrote as a text file, and says how to repair the clone',
    () =>
      inScratchRepo((repo) => {
        withHook(repo);
        repo.write('.claude/skills/first-skill', '../../.agents/skills/first-skill');
        repo.write('.claude/skills/second-skill', '../../.agents/skills/second-skill');

        const ran = hook(repo);

        expect(ran.code).toBe(0);
        expect(ran.err).toContain('warning: .claude/skills/first-skill is a text file');
        expect(ran.err).toContain('warning: .claude/skills/second-skill is a text file');
        expect(ran.err).toContain('git config core.symlinks true');
      }),
    SCRATCH_REPO_MS
  );

  it(
    'gives no warning for a link, for a folder, or when there is no .claude/skills',
    () =>
      inScratchRepo((repo) => {
        withHook(repo);
        expect(hook(repo)).toMatchObject({ code: 0, err: expect.not.stringContaining('.claude/skills') });

        mkdirSync(join(repo.dir, '.agents/skills/linked'), { recursive: true });
        mkdirSync(join(repo.dir, '.claude/skills/copied'), { recursive: true });
        // A junction needs no right on Windows; Linux and Mac ignore the type.
        symlinkSync(join(repo.dir, '.agents/skills/linked'), join(repo.dir, '.claude/skills/linked'), 'junction');

        expect(hook(repo)).toMatchObject({ code: 0, err: expect.not.stringContaining('.claude/skills') });
      }),
    SCRATCH_REPO_MS
  );

  it(
    'goes on when the check of the links fails, or is not there, and says that nothing was checked',
    () =>
      inScratchRepo((repo) => {
        withHook(repo);
        writeFileSync(join(repo.dir, 'scripts', LINKS), 'exit 1\n');
        const broken = hook(repo);
        rmSync(join(repo.dir, 'scripts', LINKS));
        const missing = hook(repo);

        for (const ran of [broken, missing]) {
          expect(ran.code).toBe(0);
          expect(ran.err).toContain('the links of .claude/skills were not checked');
        }
      }),
    SCRATCH_REPO_MS
  );
});
