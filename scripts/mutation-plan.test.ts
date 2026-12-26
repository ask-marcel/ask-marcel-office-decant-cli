import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { MOST_PIECES, faultOf, planOf, weightOf } from './mutation-plan.ts';
import { SCRATCH_REPO_MS, inScratchRepo } from './scratch-repo.ts';

const SCRIPT = join(import.meta.dir, 'mutation-plan.ts');

const sized = (weights: Readonly<Record<string, number>>): ReadonlyArray<{ readonly path: string; readonly weight: number }> =>
  Object.entries(weights).map(([path, weight]) => ({ path, weight }));

const planned = (files: string, repoFiles: Readonly<Record<string, string>>): { readonly code: number; readonly out: string; readonly err: string } => {
  const seen: Array<{ readonly code: number; readonly out: string; readonly err: string }> = [];
  inScratchRepo((repo) => {
    for (const [path, text] of Object.entries(repoFiles)) repo.write(path, text);
    repo.write('changed', files);
    seen.push(repo.run(['bash', '-c', `bun run "${SCRIPT}" < changed`]));
  });
  return seen[0] ?? { code: -1, out: '', err: '' };
};

describe('dividing the changed files into mutation pieces', () => {
  it('spreads the large files over the pieces and levels them out with the small ones', () => {
    const files = sized({ 'src/a.ts': 100_000, 'src/b.ts': 90_000, 'src/c.ts': 50_000, 'src/d.ts': 45_000, 'src/e.ts': 10_000 });

    expect(planOf(files)).toStrictEqual([
      { piece: 0, files: 'src/a.ts' },
      { piece: 1, files: 'src/b.ts' },
      { piece: 2, files: 'src/c.ts' },
      { piece: 3, files: 'src/d.ts' },
      { piece: 4, files: 'src/e.ts' },
    ]);
    expect(planOf(sized({ 'src/a.ts': 60_000, 'src/b.ts': 30_000, 'src/c.ts': 25_000 }))).toStrictEqual([
      { piece: 0, files: 'src/a.ts' },
      { piece: 1, files: 'src/b.ts' },
      { piece: 2, files: 'src/c.ts' },
    ]);
    expect(planOf(sized({ 'src/a.ts': 30_000, 'src/b.ts': 20_000, 'src/c.ts': 15_000 }))).toStrictEqual([
      { piece: 0, files: 'src/a.ts' },
      { piece: 1, files: 'src/b.ts,src/c.ts' },
    ]);
  });

  it('gives a small change one piece, and no change none', () => {
    expect(planOf(sized({ 'src/a.ts': 900, 'src/b.ts': 0 }))).toStrictEqual([{ piece: 0, files: 'src/a.ts,src/b.ts' }]);
    expect(planOf([])).toStrictEqual([]);
  });

  it('never makes more than the most pieces nor an empty one, and holds each file of this repository one time', () => {
    const paths = Bun.spawnSync(['git', 'ls-files', 'src/domain', 'src/use-cases'], { cwd: join(import.meta.dir, '..') })
      .stdout.toString()
      .trim()
      .split('\n');
    const files = paths.map((path) => ({ path, weight: Bun.file(join(import.meta.dir, '..', path)).size }));

    const pieces = planOf(files);
    const weights = pieces.map((piece) => piece.files.split(',').reduce((sum, path) => sum + (files.find((file) => file.path === path)?.weight ?? 0), 0));

    expect(pieces).toHaveLength(MOST_PIECES);
    expect(pieces.every((piece) => piece.files !== '')).toBe(true);
    expect(pieces.flatMap((piece) => piece.files.split(',')).toSorted()).toStrictEqual(paths.toSorted());
    expect(Math.max(...weights) / Math.min(...weights)).toBeLessThan(1.1);
  });

  it('names a plan that lost a file or holds one two times, and a path that Stryker would read as a pattern', () => {
    expect(faultOf(['a.ts', 'b.ts'], [{ piece: 0, files: 'b.ts,a.ts' }])).toBeUndefined();
    expect(faultOf([], [])).toBeUndefined();
    expect(faultOf(['a.ts', 'b.ts'], [{ piece: 0, files: 'a.ts' }])).toBe('the pieces do not hold each file one time');
    expect(
      faultOf(
        ['a.ts'],
        [
          { piece: 0, files: 'a.ts' },
          { piece: 1, files: 'a.ts' },
        ]
      )
    ).toBe('the pieces do not hold each file one time');
    expect(faultOf(['src/[id].ts', 'a.ts'], [])).toBe('Stryker cannot take these paths as they are: src/[id].ts');
  });

  it(
    'the command prints the count and the matrix for the output of the job, and fails on a file it cannot plan',
    () => {
      const FILES = { 'src/domain/a.ts': 'export const a = 1;\n', 'src/domain/ä.ts': 'export const b = 1;\n' };

      expect(planned('src/domain/a.ts\n', FILES)).toMatchObject({ code: 0, out: 'count=1\npieces=[{"piece":0,"files":"src/domain/a.ts"}]\n' });
      expect(planned('', FILES)).toMatchObject({ code: 0, out: 'count=0\npieces=[]\n' });
      expect(planned('src/domain/ä.ts\n', FILES)).toMatchObject({ code: 1, out: '' });
      expect(planned('src/domain/gone.ts\n', FILES)).toMatchObject({ code: 1, out: '' });
    },
    SCRATCH_REPO_MS
  );

  it(
    'a file with its changed lines weighs only these, so a small change of a large file leaves room for others',
    () => {
      const line = `export const long = '${'x'.repeat(1000)}';`;
      const files = { 'src/domain/a.ts': `${line}\n`.repeat(40), 'src/domain/b.ts': `${line}\n`.repeat(12), 'src/domain/c.ts': `${line}\n`.repeat(12) };
      const words = ['src/domain/a.ts:2-2+7^', 'src/domain/b.ts:1-6', 'src/domain/c.ts:1-5+9-9'];

      expect(
        weightOf('one\ntwo\nthree\nfour', {
          path: 'a.ts',
          spans: [
            [2, 2],
            [4, 4],
          ],
          gaps: [1],
        })
      ).toBe('two\nfour'.length);
      expect(planned(`${words.join('\n')}\n`, files)).toMatchObject({
        code: 0,
        out: `count=2\npieces=${JSON.stringify([
          { piece: 0, files: 'src/domain/a.ts:2-2+7^,src/domain/b.ts:1-6' },
          { piece: 1, files: 'src/domain/c.ts:1-5+9-9' },
        ])}\n`,
      });
    },
    SCRATCH_REPO_MS
  );
});
