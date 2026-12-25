// The tests that reach a source file through imports, for scripts/run-mutant.sh. Prints one line for each file given
// that a test reaches: its path, a tab, and those tests, with a space between them. A file that no test reaches has no line.
//
//   bun run scripts/near-tests.ts <file>...
//
// An import of types alone is none here: Bun takes it away, so no line of such a file runs in the test. A test that
// reaches a file in another way, as a program of its own for example, is not in the list. That costs time and no
// score: a mutant lives only when all of src passes too.
import { dirname, join, normalize } from 'node:path';

const transpiler = new Bun.Transpiler({ loader: 'ts' });

const importsOf = async (path: string): Promise<ReadonlyArray<string>> => {
  const text = await Bun.file(path).text();
  return transpiler
    .scanImports(text.replace(/^#!.*/, ''))
    .filter((one) => one.path.startsWith('.'))
    .map((one) => normalize(join(dirname(path), one.path)))
    .map((to) => (/\.\w+$/.test(to) ? to : `${to}.ts`));
};

export type Importers = ReadonlyMap<string, ReadonlyArray<string>>;

export const importersOf = async (paths: ReadonlyArray<string>): Promise<Importers> => {
  const edges = await Promise.all(paths.map(async (from) => (await importsOf(from)).map((to) => ({ from, to }))));
  return new Map([...Map.groupBy(edges.flat(), ({ to }) => to)].map(([to, all]) => [to, all.map(({ from }) => from)]));
};

const isTest = (path: string): boolean => path.endsWith('.test.ts');

export const testsReaching = (file: string, importers: Importers): ReadonlyArray<string> => {
  const reached = new Set([file]);
  // A set gives what is added to it while it is read, too.
  for (const path of reached) for (const from of importers.get(path) ?? []) reached.add(from);
  // The disk gives the files in its own order: sorted, the list is the same on each computer.
  return [...reached]
    .filter(isTest)
    .map((path) => `./${path}`)
    .toSorted();
};

if (import.meta.main) {
  const importers = await importersOf([...new Bun.Glob('src/**/*.ts').scanSync('.')]);
  for (const file of process.argv.slice(2)) {
    const tests = testsReaching(file, importers);
    if (tests.length > 0) console.log(`${file}\t${tests.join(' ')}`);
  }
}
