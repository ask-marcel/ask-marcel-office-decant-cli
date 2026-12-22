#!/usr/bin/env bun
// Reads a release tarball, then installs it as a person does and runs it.
//
//   bun scripts/check-release-tarball.ts <tarball>
//
// Bun and npm each install it in an empty folder with an empty home. The installed program answers
// --version and --help, and converts a workbook of the disk, which needs both the library and SheetJS from inside
// the package. Needs the npm registry. It signs in to nothing.

import { basename, dirname, join, resolve } from 'node:path';
import type { Manifest } from './release-tarball.ts';
import { NOTICES, inlinedPackages, noticeProblems } from './third-party-notices.ts';
import { INSIDE, inTemporaryFolder, insidePackages, isRegistryRange, rangesOf, run } from './release-tarball.ts';

const FOREIGN_SCOPE = '@ask-marcel/';
const STRAY = /\.test\.ts$|^src\/test-helpers\/|\.tgz$/;

type Inside = ReadonlyArray<readonly [string, ReadonlyArray<string>]>;

export const releaseProblems = (manifest: Manifest, files: ReadonlyArray<string>, inside: Inside): ReadonlyArray<string> => {
  const expected = inside.flatMap(([name, own]) => own.map((file) => `${INSIDE}/${name}/${file}`));
  return [
    ...rangesOf(manifest)
      .filter(([, range]) => !isRegistryRange(range))
      .map(([name, range]) => `package.json asks for ${name} at ${range}`),
    ...rangesOf(manifest)
      .filter(([name]) => name.startsWith(FOREIGN_SCOPE))
      .map(([name]) => `package.json asks npm for ${name}, a name that belongs to somebody else`),
    ...expected.filter((file) => !files.includes(file)).map((file) => `${file} is missing`),
    ...files.filter((file) => STRAY.test(file)).map((file) => `${file} does not belong in a release`),
  ];
};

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

const check = async (tarball: string): Promise<ReadonlyArray<string>> => {
  // By its name from its own folder: GNU tar reads the colon of a Windows path as a host.
  const listed = run(['tar', '-tzf', basename(tarball)], dirname(tarball)).split(/\r?\n/);
  const files = listed.filter((file) => file !== '' && !file.endsWith('/')).map((file) => file.replace(/^package\//, ''));
  const manifest = JSON.parse(run(['tar', '-xzOf', basename(tarball), 'package/package.json'], dirname(tarball))) as Manifest;
  const textOf = (file: string): string => run(['tar', '-xzOf', basename(tarball), `package/${file}`], dirname(tarball));
  const bundles = files.filter((file) => file.startsWith(INSIDE) && file.endsWith('dist/index.js')).map(textOf);
  const notices = noticeProblems(files.includes(NOTICES) ? textOf(NOTICES) : undefined, bundles.flatMap(inlinedPackages));
  const installed: ReadonlyArray<string>[] = [];
  for (const install of INSTALLS) installed.push(await installProblems(tarball, manifest, install));
  return [...releaseProblems(manifest, files, await insidePackages()), ...notices, ...installed.flat()];
};

const main = async (tarball: string | undefined): Promise<number> => {
  const problems = tarball === undefined ? ['give the tarball to check'] : await check(resolve(tarball));
  for (const problem of problems) console.error(`check-release-tarball: ${problem}`);
  if (problems.length > 0) return 1;
  console.log('check-release-tarball: Bun and npm install it in an empty home, and it starts and converts a workbook');
  return 0;
};

if (import.meta.main) process.exit(await main(process.argv[2]));
