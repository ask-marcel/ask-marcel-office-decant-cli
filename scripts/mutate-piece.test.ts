import { describe, expect, it } from 'bun:test';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import type { Ran } from './scratch-repo.ts';
import { SCRATCH_REPO_MS, inScratchRepo } from './scratch-repo.ts';

// Runs one piece with stand-ins for bun and bunx, which write down how they were called. Stryker's
// says how many files it took.
const piece = (files: string, taken: string, fails = ''): Ran & { readonly calls: string } => {
  const seen: Array<Ran & { readonly calls: string }> = [];
  inScratchRepo((repo) => {
    for (const name of ['bun', 'bunx']) {
      repo.write(`bin/${name}`, `#!/usr/bin/env bash\necho "${name} $*" >> calls\n${name === 'bunx' ? 'echo "INFO Instrumenter $TAKEN"\n' : ''}[ "$FAILS" != "${name}" ]\n`);
      chmodSync(join(repo.dir, 'bin', name), 0o755);
    }
    repo.write('calls', '');
    const PATH = `${join(repo.dir, 'bin')}:${process.env['PATH'] ?? ''}`;
    const ran = repo.run(['bash', join(import.meta.dir, 'mutate-piece.sh')], { PATH, MUTATE_FILES: files, TAKEN: taken, FAILS: fails });
    seen.push({ ...ran, calls: repo.run(['cat', 'calls']).out });
  });
  return seen[0] ?? { code: -1, out: '', err: '', calls: '' };
};

const FILES = 'src/domain/a.ts,src/use-cases/b.ts';
const STRYKER = `bunx stryker run --mutate ${FILES} --reporters clear-text,progress,file-scores\n`;
const TWO = 'Instrumented 2 source file(s) with 40 mutant(s)';

describe('running one mutation piece', () => {
  it(
    'mutates its files and then holds each of them to the break',
    () => {
      expect(piece(FILES, TWO)).toMatchObject({ code: 0, calls: `${STRYKER}bun run scripts/check-mutation-files.ts\n` });
    },
    SCRATCH_REPO_MS
  );

  it(
    'fails when Stryker fails, when a file is under the break, and when it has no file',
    () => {
      expect(piece(FILES, TWO, 'bunx')).toMatchObject({ code: 1, calls: STRYKER });
      expect(piece(FILES, TWO, 'bun').code).toBe(1);
      expect(piece('', TWO)).toMatchObject({ code: 1, calls: '' });
    },
    SCRATCH_REPO_MS
  );

  it(
    'fails when Stryker took fewer files than it was given, or does not say how many',
    () => {
      expect(piece(FILES, 'Instrumented 1 source file(s) with 9 mutant(s)')).toMatchObject({ code: 1, err: 'mutate-piece: Stryker took 1 file(s) of the 2 it was given\n' });
      expect(piece(FILES, '')).toMatchObject({ code: 1, err: 'mutate-piece: Stryker took no file(s) of the 2 it was given\n' });
    },
    SCRATCH_REPO_MS
  );
});

const listed = (setUp: (write: (path: string) => void, git: (args: ReadonlyArray<string>) => string, commit: (message: string) => string) => string): Ran => {
  const seen: Ran[] = [];
  inScratchRepo((repo) => {
    const base = setUp(
      (path) => repo.write(path, `export const path = '${path}';\n`),
      repo.git,
      (message) => repo.commit(message)
    );
    seen.push(repo.run(['bash', join(import.meta.dir, 'mutate-changed.sh'), '--list'], { BASE: base }));
  });
  return seen[0] ?? { code: -1, out: '', err: '' };
};

describe('listing the changed files for the plan', () => {
  it(
    'prints only the files, one a line, a name with a sign outside ASCII too, and nothing when none is in scope',
    () => {
      const some = listed((write, _git, commit) => {
        const base = commit('chore: start');
        for (const path of ['src/domain/a.ts', 'src/domain/ä.ts', 'src/domain/a.test.ts', 'src/infra/c.ts', 'src/use-cases/b.ts']) write(path);
        commit('feat: files');
        return base;
      });
      const none = listed((write, _git, commit) => {
        const base = commit('chore: start');
        write('README.md');
        commit('docs: readme');
        return base;
      });

      expect(some.code).toBe(0);
      expect(some.out.trim().split('\n').toSorted()).toStrictEqual(['src/domain/a.ts', 'src/domain/ä.ts', 'src/use-cases/b.ts'].toSorted());
      expect(none).toMatchObject({ code: 0, out: '' });
    },
    SCRATCH_REPO_MS
  );

  it(
    'fails when the base and the branch have no common commit, where the diff would name no file',
    () => {
      const ran = listed((write, git, commit) => {
        commit('chore: start');
        git(['checkout', '-q', '--orphan', 'other']);
        write('src/domain/a.ts');
        commit('feat: other');
        return 'main';
      });

      expect(ran).toMatchObject({ code: 1, out: '' });
      expect(ran.err).toContain("'main' and HEAD have no common ancestor");
    },
    SCRATCH_REPO_MS
  );

  it(
    'fails on a name in scope that git writes in quotes only, and leaves one outside the scope alone',
    () => {
      const withFile = (path: string): Ran =>
        listed((write, _git, commit) => {
          const base = commit('chore: start');
          for (const one of ['src/domain/a.ts', path]) write(one);
          commit('feat: files');
          return base;
        });

      for (const path of ['src/domain/b"c.ts', 'src/use-cases/b\tc.ts']) {
        const ran = withFile(path);
        expect(ran).toMatchObject({ code: 1, out: '' });
        expect(ran.err).toContain(`rename it: ${JSON.stringify(path)}`);
      }
      expect(withFile('docs/b"c.md')).toMatchObject({ code: 0, out: 'src/domain/a.ts\n' });
    },
    SCRATCH_REPO_MS
  );

  it(
    'fails when git cannot name the changed files, whichever of its four questions fails',
    () => {
      const codes: Array<{ readonly asked: string; readonly code: number; readonly out: string }> = [];
      inScratchRepo((repo) => {
        const base = repo.commit('chore: start');
        repo.write('src/domain/a.ts', 'export const a = 1;\n');
        repo.commit('feat: file');
        // A git that fails on the one question whose words it is given, and is the real one for the rest.
        repo.write('bin/git', '#!/usr/bin/env bash\ncase "$*" in *"$REFUSES") exit 128;; esac\nexec "$REAL_GIT" "$@"\n');
        chmodSync(join(repo.dir, 'bin', 'git'), 0o755);
        const env = { BASE: base, REAL_GIT: Bun.which('git') ?? 'git', PATH: `${join(repo.dir, 'bin')}:${process.env['PATH'] ?? ''}` };
        for (const asked of ['...HEAD', '--diff-filter=ACMR HEAD', '--cached --name-only --diff-filter=ACMR', '--others --exclude-standard', 'nothing']) {
          const { code, out } = repo.run(['bash', join(import.meta.dir, 'mutate-changed.sh'), '--list'], { ...env, REFUSES: asked });
          codes.push({ asked, code, out });
        }
      });

      expect(codes).toEqual([
        { asked: '...HEAD', code: 128, out: '' },
        { asked: '--diff-filter=ACMR HEAD', code: 128, out: '' },
        { asked: '--cached --name-only --diff-filter=ACMR', code: 128, out: '' },
        { asked: '--others --exclude-standard', code: 128, out: '' },
        { asked: 'nothing', code: 0, out: 'src/domain/a.ts\n' },
      ]);
    },
    SCRATCH_REPO_MS
  );
});
