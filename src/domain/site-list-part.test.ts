import { describe, expect, it } from 'bun:test';
import { isSiteListPart, refusedSource } from './site-list-part.ts';

describe('a part of the list of sites that Microsoft refused', () => {
  for (const [path, name] of [
    ['/me/drive/sharedWithMe', 'sites shared with you'],
    ['/me/drives', 'your OneDrive'],
    ['/me/joinedTeams', 'sites of your teams'],
    ['/teams/team-1/channels', 'sites of your teams'],
    ['/me/memberOf', 'sites of your groups'],
    ['/groups/group-1/drives', 'sites of your groups'],
    ['/me/insights/trending', 'sites you used lately'],
    ['/shares/one', 'a shared library'],
  ] as const) {
    it(`${path} is told as ${name}`, () => {
      const part = refusedSource(path);

      expect(part).toEqual({ id: `sites:${path}`, name });
      expect(part !== undefined && isSiteListPart(part)).toBe(true);
    });
  }

  it('is nothing for a site that is known: its libraries are listed when it is read', () => {
    expect(refusedSource('/sites/site-1/drives')).toBeUndefined();
  });

  it('is not mistaken for a group or a site', () => {
    expect(isSiteListPart({ id: 'group-1' })).toBe(false);
  });
});
