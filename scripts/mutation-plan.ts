// Divides the changed files of the mutation gate of .github/workflows/ci.yml into pieces that run side by
// side, each a job of its own, so that more of their changed lines fit in the time limit of a piece.
//
// It reads the files, one a line, as `mutate-changed.sh --lines` prints them, and prints two lines for
// $GITHUB_OUTPUT: `count`, the number of pieces, and `pieces`, the matrix of the jobs. A piece exists
// only when it has a file, so no job runs over nothing, and the files of the pieces together
// are the files it read: it fails when they are not.
//
//   bash scripts/mutate-changed.sh --lines | bun run scripts/mutation-plan.ts

import type { Changed } from './changed-lines.ts';
import { changedOf } from './changed-lines.ts';

export type Weighed = { readonly path: string; readonly weight: number };

export type Piece = { readonly piece: number; readonly files: string };

// GitHub runs 20 jobs of one account at the same time, and other pull requests need some of them.
export const MOST_PIECES = 8;

// The characters of the changed lines. Some 140 mutants, a quarter of an hour at the slowest pace seen (8 a
// minute, 2026-12-25), so a piece with this much ends within its time limit.
const PIECE_WEIGHT = 8000;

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
// sign in it would be mutated in part or not at all, without a word. The changed lines stand after a colon.
const PLAIN_PATH = /^[\w./-]+(?::[\d^+-]+)?$/;

export const faultOf = (paths: ReadonlyArray<string>, pieces: ReadonlyArray<Piece>): string | undefined => {
  const odd = paths.filter((path) => !PLAIN_PATH.test(path));
  if (odd.length > 0) return `Stryker cannot take these paths as they are: ${odd.join(' ')}`;
  const planned = pieces.flatMap((piece) => piece.files.split(',')).toSorted();
  return planned.join('\n') === paths.toSorted().join('\n') ? undefined : 'the pieces do not hold each file one time';
};

// The characters of the changed lines, or of the whole file when it comes without its lines.
export const weightOf = (text: string, changed: Changed | undefined): number =>
  changed === undefined ? text.length : changed.spans.flatMap(([from, to]) => text.split('\n').slice(from - 1, to)).join('\n').length;

const main = async (): Promise<number> => {
  const paths = (await Bun.stdin.text()).split('\n').filter((line) => line !== '');
  const weighed = await Promise.all(
    paths.map(async (path) => {
      const changed = changedOf(path);
      return { path, weight: weightOf(await Bun.file(changed?.path ?? path).text(), changed) };
    })
  );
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
