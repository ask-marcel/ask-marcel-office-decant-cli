import { describe, expect, it } from 'bun:test';
import { placeNames, siteUrlOfFile } from './shared-site.ts';

describe('a place whose name has the address of a site in it', () => {
  const name = 'Offsite: see https://tenant.example/sites/Offsite';

  it('keeps its name, and is not taken for that site', () => {
    expect(siteUrlOfFile(name)).toBe(name);
  });

  it('is counted by its name when two places have it', () => {
    expect(placeNames([{ name }, { name }])).toEqual([`${name} (2 places)`]);
  });
});
