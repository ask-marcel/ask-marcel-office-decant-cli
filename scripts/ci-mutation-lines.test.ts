import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { SCRATCH_REPO_MS, inScratchRepo } from './scratch-repo.ts';
import { at, steps, workflow } from './workflow-yaml';

// The owner wants no very long test on GitHub (2026-12-26): the mutation check covers the changed lines and
// stops by itself after some 25 minutes, and no workflow starts the full sweep.

const mutation = async (): Promise<unknown> => at(await workflow('ci.yml'), 'jobs', 'mutation');

describe('the time that the mutation check may take', () => {
  it('ends by itself well before the limit of its job, because a job that GitHub stops is red', async () => {
    const job = await mutation();
    const minutes = Number(at(job, 'env', 'MUTATION_MINUTES'));
    const limit = Number(at(job, 'timeout-minutes'));

    expect(minutes).toBeGreaterThan(0);
    expect(limit - minutes).toBeGreaterThanOrEqual(8);
    expect(limit).toBeLessThanOrEqual(35);
  });

  it('is not taken by a full sweep that a schedule starts', async () => {
    const names = Array.from(new Bun.Glob('*.{yml,yaml}').scanSync(join(import.meta.dir, '..', '.github', 'workflows')));
    const scheduled = await Promise.all(names.map(async (name) => ({ name, text: JSON.stringify(await workflow(name)) })));

    expect(scheduled.filter(({ text }) => text.includes('"schedule"') && /stryker|mutat/.test(text)).map(({ name }) => name)).toStrictEqual([]);
  });
});

describe('the step that tests the changed lines of a piece', () => {
  // Runs the step as GitHub does, with a stand-in for bun that says what it was called with and what it read.
  const step = async (files: string, exit: number): Promise<{ readonly code: number; readonly out: string }> => {
    const run = String(at(steps(await mutation()).at(-1), 'run'));
    const seen: Array<{ readonly code: number; readonly out: string }> = [];
    inScratchRepo((repo) => {
      repo.write('bin/bun', `#!/usr/bin/env bash\necho "bun $*"\ncat\nexit ${exit}\n`);
      repo.run(['chmod', '+x', 'bin/bun']);
      repo.write('step.sh', run);
      const { code, out } = repo.run(['bash', '-e', 'step.sh'], { PATH: `${join(repo.dir, 'bin')}:${process.env['PATH'] ?? ''}`, MUTATE_FILES: files });
      seen.push({ code, out });
    });
    return seen[0] ?? { code: -1, out: '' };
  };

  it(
    'hands each file with its lines on, fails as the check does, and fails without files, where nothing would be measured',
    async () => {
      const files = 'src/domain/a.ts:1-2+5^,src/use-cases/b.ts:3-3';
      const out = `bun run scripts/mutate-lines.ts\n${files.replace(',', '\n')}\n`;

      expect(await step(files, 0)).toStrictEqual({ code: 0, out });
      expect(await step(files, 1)).toStrictEqual({ code: 1, out });
      expect((await step('', 0)).code).not.toBe(0);
    },
    SCRATCH_REPO_MS
  );
});
