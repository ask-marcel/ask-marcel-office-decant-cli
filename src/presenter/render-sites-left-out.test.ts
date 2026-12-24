import { expect, it } from 'bun:test';
import { renderSitesLeftOut } from './render-picker.ts';

const named = (...names: ReadonlyArray<string>): ReadonlyArray<{ readonly id: string; readonly name: string }> => names.map((name, index) => ({ id: `sites:${index}`, name }));

const BY_ADDRESS = 'To copy a site that you can open, give its address: ask-marcel-office-sync --site-url <address>';

it('names the places that Microsoft refused, and says how to copy one all the same', () => {
  expect(renderSitesLeftOut({ places: named('Budget (library)', 'https://tenant.example/sites/Venues'), archived: 0 })).toBe(
    `Microsoft 365 refused these places, so they can be missing from the list of sites: Budget (library), https://tenant.example/sites/Venues. ${BY_ADDRESS}`
  );
});

it('gives the number of the sites that are locked or archived on a line of its own', () => {
  expect(renderSitesLeftOut({ places: [], archived: 1 })).toBe('The list of sites does not have 1 site that is locked or archived.');
  expect(renderSitesLeftOut({ places: named('Budget (library)'), archived: 3 }).split('\n')[1]).toBe('The list of sites does not have 3 sites that are locked or archived.');
});

it('names twenty places and counts the others', () => {
  const places = named(...Array.from({ length: 21 }, (_, index) => `place-${index}`));

  expect(renderSitesLeftOut({ places, archived: 0 })).toContain('place-19, and 1 more. To copy');
  expect(renderSitesLeftOut({ places: places.slice(0, 20), archived: 0 })).toContain('place-19. To copy');
});
