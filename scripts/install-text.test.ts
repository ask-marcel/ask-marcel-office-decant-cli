import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { name, repository, version } from '../package.json';

// A person copies this line. With the address of an older release it installs an older program, and
// with the address of another repository it installs nothing.

describe('the install text of the README', () => {
  it('names the tarball of the version in package.json, in the releases of this repository', async () => {
    const readme = await Bun.file(join(import.meta.dir, '..', 'README.md')).text();
    const home = repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
    const addresses = Array.from(readme.matchAll(/^bun add --global (https:\S+)$/gm), ([, address]) => address);

    expect(addresses).toEqual([`${home}/releases/download/v${version}/${name}-${version}.tgz`]);
  });
});
