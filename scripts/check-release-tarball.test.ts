import { describe, expect, it } from 'bun:test';
import { fileProblems, importProblems, libraryProblems, manifestProblems, releaseFiles, versionProblems } from './check-release-tarball.ts';
import type { Manifest } from './release-tarball.ts';
import { libraryManifest } from './release-tarball.ts';

const MANIFEST: Manifest = { name: 'the-program', version: '0.3.0', dependencies: { zod: '^4.6.6', '@example/reader': '~1.2.0' } };

describe('the package.json of a release', () => {
  it('passes when it names packages of the registry only', () => {
    expect(manifestProblems(MANIFEST)).toStrictEqual([]);
  });

  it('fails on a dependency that the registry does not have', () => {
    expect(manifestProblems({ ...MANIFEST, dependencies: { a: 'file:vendor/a.tgz' } })).toStrictEqual(['package.json asks for a at file:vendor/a.tgz']);
  });

  it('fails on a package of the scope that belongs to somebody else', () => {
    expect(manifestProblems({ ...MANIFEST, dependencies: { '@ask-marcel/office-read': '1.0.0' } })).toStrictEqual([
      'package.json asks npm for @ask-marcel/office-read, a name that belongs to somebody else',
    ]);
  });

  it.each(['optionalDependencies', 'peerDependencies', 'bundledDependencies', 'devDependencies', 'scripts', 'overrides', 'private', 'author', 'contributors'])(
    'fails on the field %s, whatever it holds',
    (field) => {
      expect(manifestProblems({ ...MANIFEST, [field]: {} })).toStrictEqual([`package.json has the field ${field}`]);
    }
  );
});

describe('the package.json of a library inside', () => {
  const own: Manifest = {
    name: '@example/read',
    version: '1.0.0',
    license: 'MIT',
    author: 'Somebody <somebody@example.invalid>',
    scripts: { build: 'x' },
    dependencies: { zod: '^4.6.6' },
  };

  it('holds what an import needs, and names no person', () => {
    expect(libraryManifest(own)).toStrictEqual({
      name: '@example/read',
      version: '1.0.0',
      license: 'MIT',
      type: 'module',
      main: './dist/index.js',
      exports: { '.': './dist/index.js' },
    });
    expect(libraryProblems(libraryManifest(own))).toStrictEqual([]);
  });

  it('fails with the field that names a person', () => {
    expect(libraryProblems({ ...libraryManifest(own), author: own['author'] })).toStrictEqual(['the package.json of @example/read has the field author']);
  });
});

describe('the files of a release', () => {
  const committed = ['src/main.ts', 'src/domain/a.ts', 'src/domain/a.test.ts', 'src/test-helpers/fake.ts', 'docs/notes.md'];
  const expected = releaseFiles(committed, [['@example/read', ['package.json', 'dist/index.js']]]);

  it('are the committed sources without the tests, the libraries, and the texts beside them', () => {
    expect(expected).toEqual([
      ...['package.json', 'README.md', 'LICENSE', 'THIRD-PARTY-NOTICES', 'src/main.ts', 'src/domain/a.ts'],
      ...['src/node_modules/@example/read/package.json', 'src/node_modules/@example/read/dist/index.js'],
    ]);
    expect(fileProblems(expected, expected)).toStrictEqual([]);
  });

  it.each(['src/.env', 'notes.md', 'src/domain/a.test.ts', 'src/test-helpers/fake.ts', 'src/draft.ts', 'vendor/read.tgz'])('do not include %s', (stray) => {
    expect(fileProblems([...expected, stray], expected)).toStrictEqual([`${stray} does not belong in a release`]);
  });

  it.each(['LICENSE', 'THIRD-PARTY-NOTICES', 'src/node_modules/@example/read/dist/index.js'])('must include %s', (file) => {
    expect(
      fileProblems(
        expected.filter((each) => each !== file),
        expected
      )
    ).toStrictEqual([`${file} is missing`]);
  });
});

describe('the packages that the code imports', () => {
  const imported = ['./a.ts', '../b.ts', 'node:path', 'bun', 'bun:sqlite', 'zod', 'zod/v4', '@example/reader', '@example/read'];

  it('pass when package.json asks for them or they are inside', () => {
    expect(importProblems(imported, MANIFEST, ['@example/read'])).toStrictEqual([]);
  });

  it('fail when neither has them', () => {
    expect(importProblems([...imported, 'mammoth'], MANIFEST, [])).toStrictEqual([
      'the code imports @example/read, and package.json does not ask for it',
      'the code imports mammoth, and package.json does not ask for it',
    ]);
  });
});

describe('the versions that a person gets', () => {
  it('include the one the tests ran on', () => {
    expect(versionProblems(MANIFEST, { zod: '4.6.7', '@example/reader': '1.2.9' })).toStrictEqual([]);
  });

  it('fail when the range leaves that one out, or when no test ran on the package', () => {
    expect(versionProblems(MANIFEST, { zod: '4.6.7', '@example/reader': '1.3.0' })).toStrictEqual(['package.json asks for @example/reader at ~1.2.0, and the tests ran on 1.3.0']);
    expect(versionProblems(MANIFEST, { zod: '4.6.7' })).toStrictEqual(['package.json asks for @example/reader at ~1.2.0, and the tests ran on none']);
  });
});
