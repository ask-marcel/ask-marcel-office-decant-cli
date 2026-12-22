#!/usr/bin/env bun
// Reads a release tarball, then installs it as a person does and runs it.
//
//   bun scripts/check-release-tarball.ts <tarball>
//
// Bun and npm each install it in an empty folder with an empty home. The installed program answers
// --version and --help, and converts a workbook of the disk, which needs both the library and SheetJS
// from inside the package. Needs the npm registry. It signs in to nothing.

import { basename, join, resolve } from 'node:path';
import { INSIDE, inTemporaryFolder, insidePackages, isRegistryRange, rangesOf, readLibraries, run } from './release-tarball.ts';
import type { Manifest } from './release-tarball.ts';
import { NOTICES, inlinedPackages, noticeProblems } from './third-party-notices.ts';

const ROOT = join(import.meta.dir, '..');
const FOREIGN_SCOPE = '@ask-marcel/';
const TEST_ONLY = /\.test\.ts$|^src\/test-helpers\//;

// Every field that a release may have. One that is not here can bring in a package (`optionalDependencies`,
// `peerDependencies`), run a command (`scripts`) or name a person (`author`).
const FIELDS = new Set(['name', 'version', 'description', 'keywords', 'license', 'homepage', 'repository', 'bugs', 'type', 'module', 'bin', 'files', 'engines', 'dependencies']);
const LIBRARY_FIELDS = new Set(['name', 'version', 'license', 'type', 'main', 'exports']);

const fieldProblems = (label: string, manifest: Manifest, known: ReadonlySet<string>): ReadonlyArray<string> =>
  Object.keys(manifest)
    .filter((field) => !known.has(field))
    .map((field) => `${label} has the field ${field}`);

export const libraryProblems = (library: Manifest): ReadonlyArray<string> => fieldProblems(`the package.json of ${library.name}`, library, LIBRARY_FIELDS);

export const manifestProblems = (manifest: Manifest): ReadonlyArray<string> => [
  ...fieldProblems('package.json', manifest, FIELDS),
  ...rangesOf(manifest)
    .filter(([, range]) => !isRegistryRange(range))
    .map(([name, range]) => `package.json asks for ${name} at ${range}`),
  ...rangesOf(manifest)
    .filter(([name]) => name.startsWith(FOREIGN_SCOPE))
    .map(([name]) => `package.json asks npm for ${name}, a name that belongs to somebody else`),
];

// The files of a release: the committed sources with no test, the libraries, and the texts beside them.
export const releaseFiles = (committed: ReadonlyArray<string>, inside: ReadonlyArray<readonly [string, ReadonlyArray<string>]>): ReadonlyArray<string> => [
  ...['package.json', 'README.md', 'LICENSE', NOTICES],
  ...committed.filter((file) => file.startsWith('src/') && !TEST_ONLY.test(file)),
  ...inside.flatMap(([name, own]) => own.map((file) => `${INSIDE}/${name}/${file}`)),
];

export const fileProblems = (files: ReadonlyArray<string>, expected: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...expected.filter((file) => !files.includes(file)).map((file) => `${file} is missing`),
  ...files.filter((file) => !expected.includes(file)).map((file) => `${file} does not belong in a release`),
];

const packageOf = (specifier: string): string =>
  specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');

// What the code imports has to come from inside the package or from the registry.
export const importProblems = (imported: ReadonlyArray<string>, manifest: Manifest, inside: ReadonlyArray<string>): ReadonlyArray<string> => {
  const known = new Set([...inside, ...rangesOf(manifest).map(([name]) => name)]);
  const wanted = new Set(imported.filter((specifier) => !/^(?:\.|node:|bun(?::|$))/.test(specifier)).map(packageOf));
  return [...wanted].filter((name) => !known.has(name)).map((name) => `the code imports ${name}, and package.json does not ask for it`);
};

// `tested`: the version of each package that the tests of this repository ran on.
export const versionProblems = (manifest: Manifest, tested: Readonly<Record<string, string>>): ReadonlyArray<string> =>
  rangesOf(manifest)
    .filter(([name, range]) => !Bun.semver.satisfies(tested[name] ?? '', range))
    .map(([name, range]) => `package.json asks for ${name} at ${range}, and the tests ran on ${tested[name] ?? 'none'}`);

// The caller's environment with an empty home, and nothing that points Bun, npm, the program or a
// sign-in at the real one.
const emptyHome = (home: string): Readonly<Record<string, string | undefined>> => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:ask_?marcel|npm_|bun_install|xdg_|kb_root)/i.test(key))),
  HOME: home,
  USERPROFILE: home,
  BUN_INSTALL: join(home, '.bun'),
});

// npm puts the programs in the folder itself on Windows and in its `bin` elsewhere.
const INSTALLS = [
  { label: 'bun add -g', argv: ['bun', 'add', '--global'], bins: ['.bun/bin'] },
  { label: 'npm i -g', argv: ['npm', 'install', '--global', '--prefix', 'npm'], bins: ['npm/bin', 'npm'] },
];

const workbook = async (path: string): Promise<void> => {
  const { utils, write } = await import('xlsx');
  const book = utils.book_new(utils.aoa_to_sheet([['fruit', 'plum']]), 'Sheet1');
  await Bun.write(path, write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
};

const installProblems = async (tarball: string, manifest: Manifest, { label, argv, bins }: (typeof INSTALLS)[number]): Promise<ReadonlyArray<string>> =>
  inTemporaryFolder(async (home) => {
    const env = emptyHome(home);
    const name = Object.keys(manifest.bin ?? {})[0] ?? '';
    try {
      run([...argv, tarball], home, env);
      const command = bins.map((bin) => Bun.which(name, { PATH: join(home, bin) })).find((found) => found !== null);
      if (command === undefined) return [`${label}: installed no program ${name}`];
      const version = run([command, '--version'], home, env).trim();
      const help = run([command, '--help'], home, env);
      await workbook(join(home, 'book.xlsx'));
      const note = run([command, 'get', join(home, 'book.xlsx'), '--out', join(home, 'kb')], home, env).trim();
      return [
        ...(version === manifest.version ? [] : [`${label}: --version answered ${version}`]),
        ...(help.startsWith(`Usage: ${name} `) ? [] : [`${label}: --help printed no usage`]),
        ...((await Bun.file(note).text()).includes('plum') ? [] : [`${label}: the note of a workbook does not hold its text`]),
      ];
    } catch (error) {
      return [`${label}: ${String(error)}`];
    }
  });

const importsOf = async (folder: string, files: ReadonlyArray<string>): Promise<ReadonlyArray<string>> => {
  const transpiler = new Bun.Transpiler({ loader: 'ts' });
  const texts = await Promise.all(files.filter((file) => /\.ts$|dist\/index\.js$/.test(file)).map(async (file) => Bun.file(join(folder, file)).text()));
  // The scan refuses the first line of a program, `#!/usr/bin/env bun`.
  return texts.flatMap((text) => transpiler.scanImports(text.replace(/^#!.*/, '')).map(({ path }) => path));
};

const testedVersions = async (manifest: Manifest): Promise<Readonly<Record<string, string>>> =>
  Object.fromEntries(
    await Promise.all(rangesOf(manifest).map(async ([name]) => [name, ((await Bun.file(join(ROOT, 'node_modules', name, 'package.json')).json()) as Manifest).version] as const))
  );

const readProblems = async (folder: string, files: ReadonlyArray<string>, manifest: Manifest): Promise<ReadonlyArray<string>> => {
  const inside = await insidePackages();
  const wrong = [...manifestProblems(manifest), ...fileProblems(files, releaseFiles(run(['git', 'ls-files', 'src'], ROOT).split(/\r?\n/), inside))];
  if (wrong.length > 0) return wrong;
  const libraries = (await readLibraries()).map(({ name }) => join(folder, INSIDE, name));
  const manifests = await Promise.all(libraries.map(async (library) => (await Bun.file(join(library, 'package.json')).json()) as Manifest));
  const bundles = await Promise.all(libraries.map(async (library) => Bun.file(join(library, 'dist/index.js')).text()));
  return [
    ...manifests.flatMap(libraryProblems),
    ...noticeProblems(await Bun.file(join(folder, NOTICES)).text(), bundles.flatMap(inlinedPackages)),
    ...importProblems(
      await importsOf(folder, files),
      manifest,
      inside.map(([name]) => name)
    ),
    ...versionProblems(manifest, await testedVersions(manifest)),
  ];
};

const check = async (tarball: string): Promise<ReadonlyArray<string>> =>
  inTemporaryFolder(async (work) => {
    // By its name from its own folder: GNU tar reads the colon of a Windows path as a host.
    await Bun.write(join(work, basename(tarball)), Bun.file(tarball));
    const listed = run(['tar', '-tzf', basename(tarball)], work).split(/\r?\n/);
    run(['tar', '-xzf', basename(tarball)], work);
    const files = listed.filter((file) => file !== '' && !file.endsWith('/')).map((file) => file.replace(/^package\//, ''));
    const manifest = (await Bun.file(join(work, 'package', 'package.json')).json()) as Manifest;
    const wrong = await readProblems(join(work, 'package'), files, manifest);
    // A tarball that reads wrong is not installed: one of its names can be a package of somebody else.
    if (wrong.length > 0) return wrong;
    const installed: ReadonlyArray<string>[] = [];
    for (const install of INSTALLS) installed.push(await installProblems(tarball, manifest, install));
    return installed.flat();
  });

const main = async (tarball: string | undefined): Promise<number> => {
  const problems = tarball === undefined ? ['give the tarball to check'] : await check(resolve(tarball));
  for (const problem of problems) console.error(`check-release-tarball: ${problem}`);
  if (problems.length > 0) return 1;
  console.log('check-release-tarball: Bun and npm install it in an empty home, and it starts and converts a workbook');
  return 0;
};

if (import.meta.main) process.exit(await main(process.argv[2]));
