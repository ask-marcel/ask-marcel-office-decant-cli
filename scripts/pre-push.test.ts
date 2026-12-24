import { describe, expect, it } from 'bun:test';
import { chmodSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ScratchRepo } from './scratch-repo.ts';
import { SCRATCH_REPO_MS, SCRIPTS, inScratchRepo } from './scratch-repo.ts';

// Real pushes to a remote on disk, with the hook of this repository: git decides which refs the hook
// is told of, and in what form.
type Pushed = { readonly code: number; readonly said: string };

type Pushing = {
  readonly repo: ScratchRepo;
  // One commit that adds a file named after its subject.
  readonly add: (subject: string) => void;
  readonly push: (...args: ReadonlyArray<string>) => Pushed;
};

// Fails on the tree of the commit `red`, and of every commit after it that keeps its file.
const CHECK = 'test ! -e red.ts';

const HOOK = '.githooks/pre-push';

const inClone = (scenario: (pushing: Pushing) => void): void =>
  inScratchRepo((repo) => {
    for (const path of [HOOK, 'scripts/verify-commits.sh']) repo.write(path, readFileSync(join(SCRIPTS, '..', path), 'utf8'));
    chmodSync(join(repo.dir, HOOK), 0o755);
    repo.write('.gitignore', '*.git\n');
    for (const remote of ['origin', 'other']) {
      repo.git(['init', '-q', '--bare', `${remote}.git`]);
      repo.git(['remote', 'add', remote, `./${remote}.git`]);
    }
    repo.commit('start');
    repo.git(['config', 'core.hooksPath', '.githooks']);
    const push = (...args: ReadonlyArray<string>): Pushed => {
      const { code, out, err } = repo.run(['git', 'push', ...args], { VERIFY_COMMITS_CHECK: CHECK });
      return { code, said: `${out}${err}` };
    };
    repo.git(['push', '-q', '--no-verify', 'origin', 'main']);
    scenario({
      repo,
      add: (subject) => {
        repo.write(`${subject}.ts`, subject);
        repo.commit(subject);
      },
      push,
    });
  });

// A branch that was pushed once, then moved onto a main with two more commits.
const rebased = ({ repo, add, push }: Pushing, ...own: ReadonlyArray<string>): void => {
  repo.git(['checkout', '-q', '-b', 'feature']);
  add('own-one');
  push('origin', 'feature');
  repo.git(['checkout', '-q', 'main']);
  for (const subject of ['landed-one', 'landed-two']) add(subject);
  push('origin', 'main');
  repo.git(['checkout', '-q', 'feature']);
  repo.git(['rebase', '-q', 'main']);
  for (const subject of own) add(subject);
};

const built = (said: string): ReadonlyArray<string> => [...said.matchAll(/ {2}(?:ok {4}|FAIL {2})\w+ (.+)/g)].map((match) => match[1] ?? '');

describe('pushing a branch', () => {
  it(
    'builds each commit of a rebased branch, and none that is on main',
    () => {
      inClone((clone) => {
        rebased(clone, 'own-two');

        const pushed = clone.push('--force', 'origin', 'feature');

        expect([pushed.code, built(pushed.said)]).toEqual([0, ['own-one', 'own-two']]);
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'stops at a commit of the branch that does not build, also when the one after it does',
    () => {
      inClone((clone) => {
        rebased(clone, 'red');
        clone.repo.git(['rm', '-q', 'red.ts']);
        clone.repo.commit('mended');
        const before = clone.repo.git(['ls-remote', 'origin', 'feature']);

        const pushed = clone.push('--force', 'origin', 'feature');

        expect([pushed.code, built(pushed.said)]).toEqual([1, ['own-one', 'red']]);
        expect(clone.repo.git(['ls-remote', 'origin', 'feature'])).toBe(before);
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'builds everything since the last push when the clone has no origin/main, and when it goes to another remote',
    () => {
      inClone((clone) => {
        rebased(clone);
        clone.repo.git(['push', '-q', '--no-verify', 'other', 'main~2:refs/heads/feature']);
        const all = ['landed-one', 'landed-two', 'own-one'];

        expect(built(clone.push('--force', 'other', 'feature').said)).toEqual(all);
        clone.repo.git(['update-ref', '-d', 'refs/remotes/origin/main']);
        expect(built(clone.push('--force', 'origin', 'feature').said)).toEqual(all);
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'takes no local branch and no tag of the name origin/main for the main of the remote',
    () => {
      inClone((clone) => {
        rebased(clone, 'own-two');
        clone.repo.git(['branch', 'origin/main', 'feature']);
        clone.repo.git(['tag', 'origin/main', 'feature']);

        expect(built(clone.push('--force', 'origin', 'feature').said)).toEqual(['own-one', 'own-two']);
        expect(built(clone.push('origin', 'feature:refs/heads/copy').said)).toEqual(['own-one', 'own-two']);
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'builds what is new on a push to main, and nothing for a commit that is on main',
    () => {
      inClone(({ repo, add, push }) => {
        add('landed');
        const main = push('origin', 'main');
        const copy = push('origin', 'main:refs/heads/copy');

        expect([main.code, built(main.said)]).toEqual([0, ['landed']]);
        expect([copy.code, built(copy.said)]).toEqual([0, []]);
        expect(repo.git(['ls-remote', 'origin', 'copy'])).not.toBe('');
      });
    },
    SCRATCH_REPO_MS
  );
});
