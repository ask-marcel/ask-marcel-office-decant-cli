import { MAX_CONVERSION_ATTEMPTS } from './retry-policy.ts';

// Where a file that a message links to is at the source: the item, or the address when the source did
// not say which item it leads to.
export type LinkAddress = { readonly driveId: string; readonly itemId: string } | { readonly url: string };

// A linked file that the source refused: no access, or nothing there. One such answer can be wrong, so
// the file is asked for on two later days, with one call each, and only then taken at its word. `where`
// is the thread or the day of a chat that links to it, `days` on how many days it was refused, `asked`
// the last of them.
export type RefusedLink = { readonly where: string; readonly link: LinkAddress; readonly days: number; readonly asked: string };

export const keyOf = (link: LinkAddress): string => ('url' in link ? link.url : `${link.driveId}:${link.itemId}`);

const sameLink = (left: LinkAddress, right: LinkAddress): boolean => keyOf(left) === keyOf(right);

export const isDue = (entry: RefusedLink, today: string): boolean => entry.days < MAX_CONVERSION_ATTEMPTS && entry.asked < today;

// Refused on this day too. A second answer on one day counts for nothing more.
export const refusedOn = (entry: RefusedLink, today: string): RefusedLink =>
  entry.asked === today ? entry : { ...entry, asked: today, days: Math.min(entry.days + 1, MAX_CONVERSION_ATTEMPTS) };

// What a note written now says of the links it holds: the ones refused now are kept with the days they
// had, and the others of that note are forgotten, since they opened or are no longer in it.
export const refusedNow = (entries: ReadonlyArray<RefusedLink>, where: string, links: ReadonlyArray<LinkAddress>, today: string): ReadonlyArray<RefusedLink> => {
  const others = entries.filter((entry) => entry.where !== where);
  const before = entries.filter((entry) => entry.where === where);
  const own = links
    .filter((link, at) => links.findIndex((one) => sameLink(one, link)) === at)
    .map((link) => refusedOn(before.find((entry) => sameLink(entry.link, link)) ?? { where, link, days: 0, asked: '' }, today));
  return [...others, ...own];
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

const linkOf = (raw: unknown): LinkAddress | undefined => {
  if (!isRecord(raw)) return undefined;
  const { url, driveId, itemId } = raw;
  if (typeof url === 'string') return { url };
  return typeof driveId === 'string' && typeof itemId === 'string' ? { driveId, itemId } : undefined;
};

const entryOf = (raw: unknown): ReadonlyArray<RefusedLink> => {
  if (!isRecord(raw)) return [];
  const { where, days, asked } = raw;
  const link = linkOf(raw['link']);
  return typeof where === 'string' && typeof days === 'number' && typeof asked === 'string' && link !== undefined ? [{ where, link, days, asked }] : [];
};

export const serializeRefusedLinks = (links: ReadonlyArray<RefusedLink>): string => `${JSON.stringify({ version: 1, links }, undefined, 2)}\n`;

// An entry that is not whole is dropped: its file is then asked for when its note is written again.
export const parseRefusedLinks = (raw: unknown): ReadonlyArray<RefusedLink> => (isRecord(raw) && Array.isArray(raw['links']) ? raw['links'].flatMap(entryOf) : []);
