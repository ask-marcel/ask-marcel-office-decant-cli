import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { at, steps, workflow } from './workflow-yaml';

// Dependabot proposes, a person lands: the file asks for the updates, land.yml skips a dependabot/
// branch, and the daily branch check leaves such a branch alone while its pull request waits.

const updates = async (): Promise<ReadonlyArray<unknown>> => {
  const file = at(Bun.YAML.parse(await Bun.file(join(import.meta.dir, '..', '.github', 'dependabot.yml')).text()), 'updates');
  return Array.isArray(file) ? file : [];
};

describe('the Dependabot file', () => {
  it('asks for updates of the Bun packages where bun.lock is, and of the actions of the workflows', async () => {
    expect((await updates()).map((update) => [at(update, 'package-ecosystem'), at(update, 'directory')])).toEqual([
      ['bun', '/'],
      ['github-actions', '/'],
    ]);
    expect(await Bun.file(join(import.meta.dir, '..', 'bun.lock')).exists()).toBe(true);
  });

  it('gives each update a prefix that makes a Conventional Commits header, because Dependabot adds the colon and the subject', async () => {
    expect((await updates()).map((update) => at(update, 'commit-message', 'prefix'))).toEqual(['chore(deps)', 'ci(deps)']);
  });
});

describe('a Dependabot branch', () => {
  it('never lands by itself: the skip is one of the terms of the land job that must all be true', async () => {
    const condition = String(at(await workflow('land.yml'), 'jobs', 'land', 'if'));
    expect(condition.split('&&').map((term) => term.trim())).toContain("!startsWith(github.event.workflow_run.head_branch, 'dependabot/')");
    expect(condition).not.toContain('||');
  });

  it('does not turn the daily branch check red while it waits for the owner; only a release branch is left alone too', async () => {
    const check = steps(at(await workflow('branches.yml'), 'jobs', 'branches')).find((step) => at(step, 'run') === 'bash scripts/check-branches.sh');
    expect(at(check, 'env', 'KEEP_BRANCHES')).toBe('^(release|dependabot)/');
  });
});

describe('what keeps the Dependabot skip true', () => {
  it('leaves the branch name of Dependabot as it is, because another separator gives dependabot-bun-..., which the skip does not see', async () => {
    expect((await updates()).filter((update) => at(update, 'pull-request-branch-name') !== undefined)).toStrictEqual([]);
  });

  it('opens pull requests for each ecosystem: a limit of 0 turns the updates off with no message', async () => {
    expect((await updates()).filter((update) => at(update, 'open-pull-requests-limit') === 0)).toStrictEqual([]);
  });

  it('groups only minor and patch updates, so that a major update comes alone', async () => {
    const groups = (await updates()).map((update) => Object.values(Object(at(update, 'groups'))).map((group) => at(group, 'update-types')));
    expect(groups).toEqual([[['minor', 'patch']], [['minor', 'patch']]]);
  });

  it('is in each job of land.yml, next to the term that keeps a fork out, so no second job can merge what the first one skips', async () => {
    const jobs = Object.entries(Object(at(await workflow('land.yml'), 'jobs')));
    const required = ["!startsWith(github.event.workflow_run.head_branch, 'dependabot/')", 'github.event.workflow_run.head_repository.full_name == github.repository'];
    const open = jobs.filter(([, job]) => {
      const condition = String(at(job, 'if') ?? '');
      const terms = new Set(condition.split('&&').map((term) => term.trim()));
      return condition.includes('||') || required.some((term) => !terms.has(term));
    });
    expect(jobs.map(([name]) => name)).toContain('land');
    expect(open.map(([name]) => name)).toStrictEqual([]);
  });
});
