// Divides the files that the mutation gate of .github/workflows/ci.yml mutates into pieces that run
// side by side, each a job of its own. One run over a large pull request stopped at the time limit
// of 90 minutes or ran out of heap (2026-12-23, more than 7,000 mutants).
//
// It reads the files, one a line, as `mutate-changed.sh --list` prints them, and prints two lines for
// $GITHUB_OUTPUT: `count`, the number of pieces, and `pieces`, the matrix of the jobs. A piece exists
// only when it has a file, so no job runs over nothing, and the files of the pieces together
// are the files it read: it fails when they are not.
//
//   bash scripts/mutate-changed.sh --list | bun run scripts/mutation-plan.ts

export type Weighed = { readonly path: string; readonly weight: number };

export type Piece = { readonly piece: number; readonly files: string };

// GitHub runs 20 jobs of one account at the same time, and other pull requests need some of them.
export const MOST_PIECES = 8;

// Some 700 mutants, six minutes: under this a second job costs more than it saves.
const PIECE_WEIGHT = 40_000;

type Load = { readonly weight: number; readonly files: ReadonlyArray<string> };

const lightest = (loads: ReadonlyArray<Load>): number => loads.reduce((best, load, at) => (load.weight < (loads[best]?.weight ?? Infinity) ? at : best), 0);

// The heaviest file first, each to the piece that is lightest at that moment, so the large files are
// spread and the small ones level the pieces out.
export const planOf = (files: ReadonlyArray<Weighed>): ReadonlyArray<Piece> => {
  const total = files.reduce((sum, file) => sum + file.weight, 0);
  const pieces = Math.min(MOST_PIECES, files.length, Math.max(1, Math.ceil(total / PIECE_WEIGHT)));
  const heaviestFirst = files.toSorted((a, b) => b.weight - a.weight || a.path.localeCompare(b.path));
  const empty: ReadonlyArray<Load> = Array.from({ length: pieces }, () => ({ weight: 0, files: [] }));
  const loads = heaviestFirst.reduce((carried, file) => {
    const to = lightest(carried);
    return carried.map((load, at) => (at === to ? { weight: load.weight + file.weight, files: [...load.files, file.path] } : load));
  }, empty);
  return loads.map((load, piece) => ({ piece, files: load.files.toSorted().join(',') }));
};

// Stryker takes one value of paths joined by commas and reads each as a glob, so a path with another
// sign in it would be mutated in part or not at all, without a word.
const PLAIN_PATH = /^[\w./-]+$/;

export const faultOf = (paths: ReadonlyArray<string>, pieces: ReadonlyArray<Piece>): string | undefined => {
  const odd = paths.filter((path) => !PLAIN_PATH.test(path));
  if (odd.length > 0) return `Stryker cannot take these paths as they are: ${odd.join(' ')}`;
  const planned = pieces.flatMap((piece) => piece.files.split(',')).toSorted();
  return planned.join('\n') === paths.toSorted().join('\n') ? undefined : 'the pieces do not hold each file one time';
};

const main = async (): Promise<number> => {
  const paths = (await Bun.stdin.text()).split('\n').filter((line) => line !== '');
  const weighed = await Promise.all(paths.map(async (path) => ({ path, weight: (await Bun.file(path).text()).length })));
  const pieces = planOf(weighed);
  const fault = faultOf(paths, pieces);
  if (fault !== undefined) {
    console.error(`mutation-plan: ${fault}`);
    return 1;
  }
  console.log(`count=${pieces.length}`);
  console.log(`pieces=${JSON.stringify(pieces)}`);
  return 0;
};

if (import.meta.main) process.exit(await main());
