import { describe, expect, it } from 'bun:test';
import { placeNames, siteUrlOfFile, unlistedPlaces } from './shared-site.ts';

const HOST = 'https://tenant.example';

describe('the site of a file that was refused', () => {
  it.each([
    ['a team', `${HOST}/teams/Offsite/Shared%20Documents/Plan.docx`, `${HOST}/teams/Offsite`],
    ['a link with one word before the site', `${HOST}/r/sites/Offsite/Shared%20Documents/Plan.docx`, `${HOST}/sites/Offsite`],
    ['an address with no lock', 'http://tenant.example/sites/Offsite/Shared%20Documents/Plan.docx', 'http://tenant.example/sites/Offsite'],
  ])('is read from %s', (_, file, site) => {
    expect(siteUrlOfFile(file)).toBe(site);
  });

  it.each([
    ['no site', `${HOST}/r/Offsite/Plan.docx`],
    ['the root of the sites only', `${HOST}/sites`],
    ['one word', `${HOST}/Offsite`],
  ])('stays the address as it came when that has %s', (_, address) => {
    expect(siteUrlOfFile(address)).toBe(address);
  });
});

describe('a place that was refused', () => {
  it.each([
    ['a subsite, when a site has the same letters', `${HOST}/sites/Team/Offsite`, `${HOST}/sites/TeamOffsite`],
    ['a site, when another one is spelled in nearly the same way', `${HOST}/sites/Straße`, `${HOST}/sites/Strasse`],
  ])('is still named: %s', (_, name, listed) => {
    expect(unlistedPlaces([{ name }], [listed])).toEqual([{ name }]);
    expect(placeNames([{ name }, { name: listed }])).toEqual([name, listed]);
  });

  it('is named one time when its address with no lock came in two spellings', () => {
    const name = 'http://tenant.example/sites/Offsite';

    expect(placeNames([{ name }, { name: `${name.replace('Offsite', 'OFFSITE')}/` }])).toEqual([name]);
  });
});
