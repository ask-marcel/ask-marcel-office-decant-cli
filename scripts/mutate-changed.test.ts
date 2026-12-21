import { describe, expect, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ScratchRepo } from './scratch-repo.ts';
import { inScratchRepo, SCRATCH_REPO_MS } from './scratch-repo.ts';

const SCRIPT = join(import.meta.dir, 'mutate-changed.sh');
const ZERO = '0000000000000000000000000000000000000000';

type Ran = { readonly code: number; readonly out: string; readonly calls: ReadonlyArray<string> };

type Repo = {
  // Commits the files named, each written with its own path as content, and answers the commit's id.
  readonly commit: (...files: ReadonlyArray<string>) => string;
  readonly push: () => void;
  // Runs mutate-changed.sh with only the environment given, Stryker and the per-file check replaced
  // by stand-ins that write down how they were called.
  readonly mutate: (env: Readonly<Record<string, string>>) => Ran;
};

const git = (dir: string, args: ReadonlyArray<string>): string =>
  Bun.spawnSync(['git', '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir })
    .stdout.toString()
    .trim();

// A stand-in for bun and bunx: it writes its name and arguments to the calls file, and fails when
// STAND_IN_FAILS names it.
const STAND_IN = '#!/usr/bin/env bash\necho "$(basename "$0") $*" >> "$CALLS"\n[ "${STAND_IN_FAILS:-}" != "$(basename "$0")" ]\n';

// The environment of the run, without the GITHUB_* variables a CI runner of this suite carries.
const outsideActions = (): Record<string, string> =>
  Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => !entry[0].startsWith('GITHUB_') && entry[0] !== 'BASE' && entry[1] !== undefined));

const inRepo = (scenario: (repo: Repo) => void): void => {
  const root = mkdtempSync(join(tmpdir(), 'mutate-changed-'));
  const dir = join(root, 'work');
  const remote = join(root, 'remote.git');
  const bin = join(root, 'bin');
  try {
    for (const path of [dir, bin]) mkdirSync(path);
    for (const name of ['bun', 'bunx']) {
      writeFileSync(join(bin, name), STAND_IN);
      chmodSync(join(bin, name), 0o755);
    }
    Bun.spawnSync(['git', 'init', '-q', '--bare', '-b', 'main', remote]);
    git(dir, ['init', '-q', '-b', 'main']);
    git(dir, ['remote', 'add', 'origin', remote]);
    scenario({
      commit: (...files) => {
        for (const file of files) {
          mkdirSync(join(dir, dirname(file)), { recursive: true });
          writeFileSync(join(dir, file), `export const path = '${file}';\n`);
        }
        git(dir, ['add', '-A']);
        git(dir, ['commit', '-q', '-m', `add ${files.join(' ')}`]);
        return git(dir, ['rev-parse', 'HEAD']);
      },
      push: () => {
        git(dir, ['push', '-q', '-u', 'origin', 'main']);
      },
      mutate: (env) => {
        const calls = join(root, 'calls');
        writeFileSync(calls, '');
        const ran = Bun.spawnSync(['bash', SCRIPT], { cwd: dir, env: { ...outsideActions(), PATH: `${bin}:${process.env['PATH'] ?? ''}`, CALLS: calls, ...env } });
        const written = Bun.spawnSync(['cat', calls]).stdout.toString().trim();
        return { code: ran.exitCode, out: ran.stdout.toString() + ran.stderr.toString(), calls: written === '' ? [] : written.split('\n') };
      },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const strykerOver = (files: string): string => `bunx stryker run --mutate ${files}`;
const CHECK = 'bun run scripts/check-mutation-files.ts';

describe('mutating the files a pull request or a push to main changed', () => {
  it('a push to main of two commits mutates the files of both, though main on the runner is already the pushed tip', () => {
    inRepo((repo) => {
      const before = repo.commit('README.md');
      repo.push();
      repo.commit('src/domain/mail.ts');
      repo.commit('src/use-cases/sync.ts');
      repo.push();

      const ran = repo.mutate({ GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_BEFORE: before });

      expect(ran.code).toBe(0);
      expect(ran.calls).toStrictEqual([strykerOver('src/domain/mail.ts,src/use-cases/sync.ts'), CHECK]);
    });
  });

  it('a push with no earlier tip, a new branch, mutates the files of the last commit', () => {
    inRepo((repo) => {
      repo.commit('src/domain/mail.ts');
      repo.commit('src/domain/thread.ts');
      repo.push();

      const ran = repo.mutate({ GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_BEFORE: ZERO });

      expect(ran.code).toBe(0);
      expect(ran.calls).toStrictEqual([strykerOver('src/domain/thread.ts'), CHECK]);
    });
  });

  it('a push whose earlier tip is gone, after a force push, mutates the files of the last commit', () => {
    inRepo((repo) => {
      repo.commit('src/domain/mail.ts');
      repo.commit('src/domain/thread.ts');
      repo.push();

      const ran = repo.mutate({ GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_BEFORE: '1234567890abcdef1234567890abcdef12345678' });

      expect(ran.calls).toStrictEqual([strykerOver('src/domain/thread.ts'), CHECK]);
    });
  });

  it('the first push of a repository mutates every file in scope', () => {
    inRepo((repo) => {
      repo.commit('src/domain/mail.ts', 'src/use-cases/sync.ts', 'README.md');
      repo.push();

      const ran = repo.mutate({ GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_BEFORE: ZERO });

      expect(ran.code).toBe(0);
      expect(ran.calls).toStrictEqual([strykerOver('src/domain/mail.ts,src/use-cases/sync.ts'), CHECK]);
    });
  });

  it('a pull request mutates every file its branch changed against main', () => {
    inRepo((repo) => {
      repo.commit('README.md');
      repo.push();
      repo.commit('src/domain/mail.ts');
      repo.commit('src/use-cases/sync.ts');

      const ran = repo.mutate({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' });

      expect(ran.code).toBe(0);
      expect(ran.calls).toStrictEqual([strykerOver('src/domain/mail.ts,src/use-cases/sync.ts'), CHECK]);
    });
  });

  it('on a computer it mutates the files changed since the last push', () => {
    inRepo((repo) => {
      repo.commit('src/domain/mail.ts');
      repo.push();
      repo.commit('src/domain/thread.ts');

      const ran = repo.mutate({});

      expect(ran.calls).toStrictEqual([strykerOver('src/domain/thread.ts'), CHECK]);
    });
  });

  it('a change to tests, ports and prose only mutates nothing and passes', () => {
    inRepo((repo) => {
      const before = repo.commit('README.md');
      repo.push();
      repo.commit('src/domain/mail.test.ts', 'src/use-cases/ports/reader.ts', 'src/infra/graph.ts', 'docs/notes.md');
      repo.push();

      const ran = repo.mutate({ GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_BEFORE: before });

      expect(ran.code).toBe(0);
      expect(ran.calls).toStrictEqual([]);
      expect(ran.out).toContain('no files in mutation scope changed');
    });
  });

  it('a base that does not exist fails rather than passing over nothing', () => {
    inRepo((repo) => {
      repo.commit('src/domain/mail.ts');

      const ran = repo.mutate({ BASE: 'no-such-ref' });

      expect(ran.code).toBe(1);
      expect(ran.calls).toStrictEqual([]);
      expect(ran.out).toContain("base ref 'no-such-ref' does not exist");
    });
  });

  it('a Stryker run that fails the break fails the gate before the per-file check', () => {
    inRepo((repo) => {
      repo.commit('README.md');
      repo.push();
      repo.commit('src/domain/mail.ts');

      const ran = repo.mutate({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main', STAND_IN_FAILS: 'bunx' });

      expect(ran.code).not.toBe(0);
      expect(ran.calls).toStrictEqual([strykerOver('src/domain/mail.ts')]);
    });
  });

  it('a file under the break fails the gate through the per-file check', () => {
    inRepo((repo) => {
      repo.commit('README.md');
      repo.push();
      repo.commit('src/domain/mail.ts');

      const ran = repo.mutate({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main', STAND_IN_FAILS: 'bun' });

      expect(ran.code).not.toBe(0);
      expect(ran.calls).toStrictEqual([strykerOver('src/domain/mail.ts'), CHECK]);
    });
  });
});

// Runs mutate-changed.sh in a scratch repository, git's GIT_* variables taken out of its
// environment, Stryker and the per-file check replaced by the stand-ins above, and the base
// variables a CI runner of this suite carries emptied so the push range is the one under test.
const pushedTo = (repo: ScratchRepo, before: string): ReturnType<ScratchRepo['run']> => {
  const bin = mkdtempSync(join(tmpdir(), 'mutate-stand-ins-'));
  try {
    for (const name of ['bun', 'bunx']) {
      writeFileSync(join(bin, name), STAND_IN);
      chmodSync(join(bin, name), 0o755);
    }
    const env = { PATH: `${bin}:${process.env['PATH'] ?? ''}`, CALLS: join(bin, 'calls'), BASE: '', GITHUB_BASE_REF: '', GITHUB_EVENT_NAME: 'push' };
    return repo.run(['bash', SCRIPT], { ...env, GITHUB_EVENT_BEFORE: before });
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
};

describe('saying which base a push is mutated against', () => {
  it(
    'a push whose earlier tip is not in the clone names that commit and says only the last commit is mutated',
    () => {
      inScratchRepo((repo) => {
        repo.write('src/domain/mail.ts', 'export const mail = 1;\n');
        repo.commit('feat: mail');
        repo.write('src/domain/thread.ts', 'export const thread = 1;\n');
        repo.commit('feat: thread');

        const ran = pushedTo(repo, '1234567890abcdef1234567890abcdef12345678');

        expect(ran.err).toContain("mutate:changed: the push's earlier tip 1234567890abcdef1234567890abcdef12345678 is not a commit in this clone: base HEAD~1");
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'a push with no earlier tip says that it mutates against the commit before HEAD, and why',
    () => {
      inScratchRepo((repo) => {
        repo.write('src/domain/mail.ts', 'export const mail = 1;\n');
        repo.commit('feat: mail');
        repo.write('src/domain/thread.ts', 'export const thread = 1;\n');
        repo.commit('feat: thread');

        const ran = pushedTo(repo, ZERO);

        expect(ran.out).toContain('mutate:changed: the push has no earlier tip (a new branch): base HEAD~1');
      });
    },
    SCRATCH_REPO_MS
  );
});
