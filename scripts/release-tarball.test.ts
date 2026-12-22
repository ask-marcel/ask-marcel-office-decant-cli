import { describe, expect, it } from 'bun:test';
import type { Manifest } from './release-tarball.ts';
import { isRegistryRange, releaseManifest } from './release-tarball.ts';

// The file a person installs. The two Microsoft 365 libraries go into it, because their names on npm
// belong to somebody else, and because neither npm nor Bun finds a tarball inside a tarball.

const library: Manifest = {
  name: '@example/read',
  version: '1.0.0',
  dependencies: { zod: '^4.6.6', unpdf: '>=1.6.2 <1.8.0', 'update-notifier': '^7.3.1', xlsx: 'https://example.invalid/xlsx-0.20.3.tgz' },
};
const program: Manifest = {
  name: 'the-program',
  version: '0.3.0',
  private: true,
  bin: { 'the-program': 'src/main.ts' },
  scripts: { test: 'bun test' },
  devDependencies: { typescript: '^6.0.3' },
  overrides: { zod: '^4.6.6' },
  dependencies: { '@example/read': 'file:vendor/read-1.0.0-20261222.tgz', winston: '^3.19.0' },
};

describe('the package.json of the release', () => {
  it('names what the program and its libraries need from the registry, and nothing else', () => {
    expect(releaseManifest(program, [library])).toStrictEqual({
      name: 'the-program',
      version: '0.3.0',
      bin: { 'the-program': 'src/main.ts' },
      dependencies: { unpdf: '>=1.6.2 <1.8.0', winston: '^3.19.0', zod: '^4.6.6' },
    });
  });

  it('takes the range of an override, since no installer reads the overrides of a package', () => {
    const own: Manifest = { ...program, overrides: { unpdf: '^1.7.5' } };

    expect(releaseManifest(own, [library]).dependencies).toEqual({ unpdf: '^1.7.5', winston: '^3.19.0', zod: '^4.6.6' });
  });

  it('refuses two ranges for one package, since only one of them could be installed', () => {
    const other: Manifest = { name: '@example/write', version: '1.0.0', dependencies: { winston: '^2.0.0' } };

    expect(() => releaseManifest(program, [library, other])).toThrow('winston');
  });
});

describe('a range that a registry answers', () => {
  it.each(['^1.2.3', '~4.0.11', '>=1.6.2 <1.8.0', '1.0.0'])('is %s', (range) => {
    expect(isRegistryRange(range)).toBe(true);
  });

  it.each(['file:vendor/read-1.0.0.tgz', 'https://example.invalid/x.tgz', 'workspace:*', 'github:example/x'])('is not %s', (range) => {
    expect(isRegistryRange(range)).toBe(false);
  });
});
