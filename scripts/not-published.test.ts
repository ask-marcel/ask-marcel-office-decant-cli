import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import manifest from '../package.json';

// The two Microsoft 365 libraries are tarballs in vendor/, which `files` leaves out, so a package made
// today would not install. Until they come from a registry, npm and Bun must refuse to publish it.

const root = join(import.meta.dir, '..');
const tarballs = Object.values(manifest.dependencies).filter((range) => range.startsWith('file:'));

describe('the package of ask-marcel-office-sync', () => {
  it('cannot be published while it depends on a tarball of the repository', () => {
    expect(tarballs.length === 0 || (manifest as { readonly private?: boolean }).private === true).toBe(true);
  });

  it('is described in the README with the date of each library it holds', async () => {
    const readme = await Bun.file(join(root, 'README.md')).text();
    const dates = tarballs.map((range) => /-(\d{4})(\d{2})(\d{2})\.tgz$/.exec(range)?.slice(1).join('-'));

    expect(dates.filter((date) => date === undefined || !readme.includes(date))).toStrictEqual([]);
  });

  // The npm package that the page warns about has the name of before. It is not a name of this program.
  it('is not the package on npm that the README tells people not to use', async () => {
    const readme = await Bun.file(join(root, 'README.md')).text();

    expect(readme).toContain('The package `ask-marcel-decant` on npm is version 0.1.1 of 12 November 2026.');
    expect(readme).not.toContain(`\`${manifest.name}\` on npm`);
  });
});
