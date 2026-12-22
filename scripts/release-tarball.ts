#!/usr/bin/env bun
// The tarball of a release: the file that a person installs.
//
//   bun scripts/release-tarball.ts <folder>   writes the tarball and SHA256SUMS
//
// Run it after `bun install --frozen-lockfile`, with GNU tar. On Linux the same commit gives the same bytes.
// scripts/check-release-tarball.ts installs the result as a person does.
//
// `bun pm pack` alone makes a package that nobody can install: the two Microsoft 365 libraries are
// tarballs in vendor/, and neither Bun nor npm finds a tarball inside a tarball. Their names on npm
// belong to somebody else. So both go in unpacked under src/node_modules, where Bun looks when a file
// of src/ imports them, and package.json names only what the registry has. A dependency of theirs that
// is a URL (SheetJS) goes in the same way, because npm 12 refuses to install one.

import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import program from '../package.json';
import { NOTICES, inlinedPackages, noticesOf } from './third-party-notices.ts';

export type Manifest = {
  readonly name: string;
  readonly version: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly bin?: Readonly<Record<string, string>>;
  readonly [field: string]: unknown;
};

const ROOT = join(import.meta.dir, '..');
export const INSIDE = 'src/node_modules';

// Only the command program of a library uses it, and only the library is inside.
const COMMAND_ONLY: ReadonlySet<string> = new Set(['update-notifier']);

// What `import` of each package inside loads, and its licence.
const LIBRARY_FILES: ReadonlyArray<string> = ['package.json', 'LICENSE', 'dist/index.js'];
const URL_FILES: Readonly<Record<string, ReadonlyArray<string>>> = { xlsx: ['package.json', 'LICENSE', 'xlsx.mjs'] };

export const isRegistryRange = (range: string): boolean => /^[\w\s.^~<>=|-]+$/.test(range);

export const rangesOf = (manifest: Manifest): ReadonlyArray<readonly [string, string]> => Object.entries(manifest.dependencies ?? {});

const urlNames = (libraries: ReadonlyArray<Manifest>): ReadonlyArray<string> =>
  libraries.flatMap((library) =>
    rangesOf(library)
      .filter(([, range]) => !isRegistryRange(range))
      .map(([name]) => name)
  );

// Two ranges for one package stop the release: a silent choice would give one of the libraries a
// version it was never tested with.
const mergedRanges = (packages: ReadonlyArray<Manifest>, tested: Readonly<Record<string, string>>): Readonly<Record<string, string>> => {
  const merged = new Map<string, string>();
  for (const [name, asked] of packages.flatMap(rangesOf)) {
    if (!isRegistryRange(asked) || COMMAND_ONLY.has(name)) continue;
    const range = tested[name] ?? asked;
    const known = merged.get(name) ?? range;
    if (known !== range) throw new Error(`release-tarball: ${name} is asked for at ${known} and at ${range}`);
    merged.set(name, range);
  }
  return Object.fromEntries([...merged].toSorted(([a], [b]) => a.localeCompare(b, 'en')));
};

// What only the repository uses. `private` keeps its folder off npm, and this file could go there. No
// installer reads the `overrides` of a package it installs, so their ranges go into the dependencies:
// a person gets the versions that the tests ran on.
const REPOSITORY_ONLY: ReadonlySet<string> = new Set(['private', 'scripts', 'devDependencies', 'overrides']);

export const releaseManifest = (own: Manifest, libraries: ReadonlyArray<Manifest>): Manifest => ({
  ...(Object.fromEntries(Object.entries(own).filter(([field]) => !REPOSITORY_ONLY.has(field))) as Manifest),
  dependencies: mergedRanges([own, ...libraries], (own['overrides'] ?? {}) as Readonly<Record<string, string>>),
});

// What an `import` of a library needs. Its own file also names a person and his mail address.
export const libraryManifest = ({ name, version, license }: Manifest): Manifest => ({
  name,
  version,
  license,
  type: 'module',
  main: './dist/index.js',
  exports: { '.': './dist/index.js' },
});

export const run = (argv: ReadonlyArray<string>, cwd: string, env: Readonly<Record<string, string | undefined>> = process.env): string => {
  const ran = Bun.spawnSync([...argv], { cwd, env: { ...env }, timeout: 300_000 });
  const said = `${ran.stdout.toString()}${ran.stderr.toString()}`;
  if (ran.exitCode !== 0) throw new Error(`${argv.slice(0, 3).join(' ')} ended with ${ran.exitCode}: ${said.slice(0, 600)}`);
  return ran.stdout.toString();
};

export const readLibraries = async (): Promise<ReadonlyArray<Manifest>> =>
  Promise.all(
    rangesOf(program)
      .filter(([, range]) => range.startsWith('file:'))
      .map(async ([name]) => (await Bun.file(join(ROOT, 'node_modules', name, 'package.json')).json()) as Manifest)
  );

const urlFiles = (name: string): ReadonlyArray<string> => {
  const files = URL_FILES[name];
  if (files === undefined) throw new Error(`release-tarball: ${name} comes from a URL and has no list of files (URL_FILES)`);
  return files;
};

// Each package that goes inside, with its files.
export const insidePackages = async (): Promise<ReadonlyArray<readonly [string, ReadonlyArray<string>]>> => {
  const libraries = await readLibraries();
  return [...libraries.map(({ name }) => [name, LIBRARY_FILES] as const), ...urlNames(libraries).map((name) => [name, urlFiles(name)] as const)];
};

// The licence of each package inside a bundled library. One with no file in vendor/licenses/ stops the release.
const notices = async (inside: ReadonlyArray<readonly [string, ReadonlyArray<string>]>): Promise<string> => {
  const bundles = inside.flatMap(([name, files]) => files.filter((file) => file.endsWith('dist/index.js')).map((file) => Bun.file(join(ROOT, 'node_modules', name, file)).text()));
  const names = Array.from(new Set((await Promise.all(bundles)).flatMap(inlinedPackages)));
  return noticesOf(await Promise.all(names.map(async (name) => ({ name, text: await Bun.file(join(ROOT, 'vendor', 'licenses', `${name.replace('/', '__')}.txt`)).text() }))));
};

export const inTemporaryFolder = async <T>(work: (folder: string) => Promise<T>): Promise<T> => {
  const folder = mkdtempSync(join(tmpdir(), 'release-tarball-'));
  try {
    return await work(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
};

const writeManifest = async (folder: string, manifest: Manifest): Promise<number> => Bun.write(join(folder, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);

const build = async (out: string): Promise<string> =>
  inTemporaryFolder(async (folder) => {
    const target = join(folder, 'package');
    run(['bun', 'pm', 'pack', '--destination', folder], ROOT);
    run(['tar', '-xzf', readdirSync(folder).find((file) => file.endsWith('.tgz')) ?? ''], folder);
    const inside = await insidePackages();
    for (const [name, files] of inside) {
      for (const file of files) await Bun.write(join(target, INSIDE, name, file), Bun.file(join(ROOT, 'node_modules', name, file)));
    }
    const libraries = await readLibraries();
    for (const library of libraries) await writeManifest(join(target, INSIDE, library.name), libraryManifest(library));
    await writeManifest(target, releaseManifest(program, libraries));
    await Bun.write(join(target, NOTICES), await notices(inside));
    // Sorted names, one owner and the time of the commit, so the bytes depend on the content alone.
    const time = run(['git', 'log', '-1', '--format=%ct'], ROOT).trim();
    const same = ['--sort=name', `--mtime=@${time}`, '--owner=0', '--group=0', '--numeric-owner', '--mode=u=rwX,go=rX', '--format=ustar'];
    run(['tar', ...same, '-cf', 'out.tar', 'package'], folder);
    run(['gzip', '-9', '-n', 'out.tar'], folder);
    const file = `${program.name}-${program.version}.tgz`;
    await Bun.write(join(out, file), Bun.file(join(folder, 'out.tar.gz')));
    const sum = new Bun.CryptoHasher('sha256').update(await Bun.file(join(out, file)).arrayBuffer()).digest('hex');
    await Bun.write(join(out, 'SHA256SUMS'), `${sum}  ${file}\n`);
    return join(out, file);
  });

if (import.meta.main) {
  const out = process.argv[2];
  if (out === undefined || out.startsWith('-')) {
    console.error('release-tarball: give the folder for the tarball, for example: bun scripts/release-tarball.ts release-out');
    process.exit(1);
  }
  console.log(await build(resolve(out)));
}
