import { describe, expect, it } from 'bun:test';
import { releaseProblems } from './check-release-tarball.ts';
import type { Manifest } from './release-tarball.ts';

describe('the check of a release tarball', () => {
  const manifest: Manifest = { name: 'the-program', version: '0.3.0', dependencies: { zod: '^4.6.6', unpdf: '>=1.6.2 <1.8.0' } };
  const inside = [
    ['@example/read', ['package.json', 'dist/index.js']],
    ['xlsx', ['xlsx.mjs']],
  ] as const;
  const files = ['package.json', 'src/main.ts', 'src/node_modules/@example/read/package.json', 'src/node_modules/@example/read/dist/index.js', 'src/node_modules/xlsx/xlsx.mjs'];

  it('finds nothing wrong with the right one', () => {
    expect(releaseProblems(manifest, files, inside)).toStrictEqual([]);
  });

  it('names a dependency that the registry does not have', () => {
    expect(releaseProblems({ ...manifest, dependencies: { a: 'file:vendor/a.tgz' } }, files, inside)).toStrictEqual(['package.json asks for a at file:vendor/a.tgz']);
  });

  it('names a package of the scope that belongs to somebody else', () => {
    expect(releaseProblems({ ...manifest, dependencies: { '@ask-marcel/office-read': '1.0.0' } }, files, inside)).toStrictEqual([
      'package.json asks npm for @ask-marcel/office-read, a name that belongs to somebody else',
    ]);
  });

  it('names a file of a library that is not inside', () => {
    expect(releaseProblems(manifest, files.slice(0, -1), inside)).toStrictEqual(['src/node_modules/xlsx/xlsx.mjs is missing']);
  });

  it('names a test, a helper of the tests and a tarball that got inside', () => {
    const stray = ['src/domain/a.test.ts', 'src/test-helpers/fake.ts', 'vendor/read.tgz'];

    expect(releaseProblems(manifest, [...files, ...stray], inside)).toStrictEqual(stray.map((file) => `${file} does not belong in a release`));
  });
});
