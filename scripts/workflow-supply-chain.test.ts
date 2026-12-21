import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { at, steps, workflow } from './workflow-yaml';

// What the workflows run that this repository did not write (atelier references/delivery.md). A tag
// can be moved to other code at any time, and land.yml holds a token that writes to contents and
// pull requests, so each action runs at a full commit, with its release named in a comment.

const WORKFLOWS = join(import.meta.dir, '..', '.github', 'workflows');
const PINNED = /^[\w.-]+: (?:\.\/\S+|[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[0-9a-f]{40})$/;

const actionsOf = (file: unknown): ReadonlyArray<unknown> =>
  Object.values(Object(at(file, 'jobs')))
    .flatMap((job) => [at(job, 'uses'), ...steps(job).map((step) => at(step, 'uses'))])
    .filter((use) => use !== undefined);

describe('workflow supply chain', () => {
  it('pins each action of every workflow at a full commit, so no moving tag runs in the job that can write', async () => {
    const names = Array.from(new Bun.Glob('*.{yml,yaml}').scanSync(WORKFLOWS)).toSorted((a, b) => a.localeCompare(b));
    const uses = (await Promise.all(names.map(async (name) => actionsOf(await workflow(name)).map((use) => `${name}: ${String(use)}`)))).flat();

    expect(names.length).toBeGreaterThanOrEqual(5);
    expect(uses.length).toBeGreaterThanOrEqual(8);
    expect(uses.filter((use) => !PINNED.test(use))).toStrictEqual([]);
  });

  it('refuses a moving tag, a branch and a short commit, and passes a full commit and a local action', () => {
    const pinned = [`actions/checkout@${'ab'.repeat(20)}`, `github/codeql-action/init@${'ab'.repeat(20)}`, './.github/actions/setup'];
    const moving = ['actions/checkout@v7', 'oven-sh/setup-bun@main', 'actions/checkout@3d3c42e', `actions/checkout@${'AB'.repeat(20)}`];

    expect([...moving, ...pinned].filter((use) => PINNED.test(`ci.yml: ${use}`))).toStrictEqual(pinned);
  });

  it('unpacks gitleaks only after the archive of its pinned release matched a SHA-256, so a changed download stops the gates', async () => {
    const install = steps(at(await workflow('ci.yml'), 'jobs', 'gates')).find((step) => String(at(step, 'run')).includes('gitleaks/releases/download/'));
    const lines = String(at(install, 'run'))
      .split('\n')
      .map((line) => line.trim());
    const download = lines.findIndex((line) => /\/download\/v(\d+\.\d+\.\d+)\/gitleaks_\1_linux_x64\.tar\.gz\b/.test(line));
    const check = lines.findIndex((line) => /^echo "[0-9a-f]{64} {2}gitleaks\.tar\.gz" \| sha256sum -c -/.test(line));
    const unpack = lines.findIndex((line) => line.startsWith('tar '));

    expect(download).toBeGreaterThanOrEqual(0);
    expect(check).toBeGreaterThan(download);
    expect(unpack).toBeGreaterThan(check);
  });
});
