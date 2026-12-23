import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { canonicalCursor } from '../domain/utilities/graph-cursor.ts';
import type { DriveReaderError } from '../use-cases/ports/drive-reader.ts';
import type { MarcelCall } from './drive-reader-marcel.ts';

// Graph answers a list one page at a time, and a page that is not the last one names the next. A list
// read from its first page only looks exactly like a list that ends there, so each list request of the
// readers goes through here, and lint refuses one that does not (`eslint.config.js`).

// More pages than any list a person can open. A list longer than this is refused, and the refusal
// says so: a chain of pages with no end would otherwise keep the run busy for ever.
export const MOST_PAGES = 10_000;

const NEXT_LINK = '@odata.nextLink';

export type PageRequest = {
  readonly name: string;
  readonly params: Record<string, string>;
  // What each later page is asked with: Graph honours a page size only on the request that carries it.
  readonly onward?: Readonly<Record<string, string>>;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const entriesOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const cursorAt = (value: Record<string, unknown>, key: string): string | undefined => {
  const link = value[key];
  return typeof link === 'string' ? canonicalCursor(link) : undefined;
};

const nextOf = (page: unknown): string | undefined => (isRecord(page) ? cursorAt(page, NEXT_LINK) : undefined);

const tooLong = (name: string): Result<never, DriveReaderError> =>
  err({
    kind: 'permanent',
    message: `the list did not end after ${MOST_PAGES} pages (${name})`,
  });

const itemsOf = (page: unknown): ReadonlyArray<unknown> => (isRecord(page) ? entriesOf(page['value']) : []);

type PageRead<T> = (page: unknown) => Promise<Result<T, DriveReaderError>>;

// The pages from one request on, each read as it comes, so a long list is not held twice in memory.
// The `seen` set ends a link that points back at a page already read.
const pagesFrom = async <T>(call: MarcelCall, request: PageRequest, source: string, read: PageRead<T>): Promise<Result<ReadonlyArray<T>, DriveReaderError>> => {
  const pages: T[] = [];
  const seen = new Set<string>();
  let next: { readonly name: string; readonly params: Record<string, string> } | undefined = request;
  while (next !== undefined) {
    if (pages.length === MOST_PAGES) return tooLong(source);
    const answered = await call(next.name, next.params);
    if (!answered.ok) return answered;
    const page = await read(answered.value);
    if (!page.ok) return page;
    pages.push(page.value);
    const link = nextOf(answered.value);
    next = link === undefined || seen.has(link) ? undefined : { name: 'next-page', params: { url: link, ...request.onward } };
    if (link !== undefined) seen.add(link);
  }
  return ok(pages);
};

const itemsRead: PageRead<ReadonlyArray<unknown>> = async (page) => ok(itemsOf(page));

// A list inside an entry (`replies` of a post, `checklistItems` of a task) is cut too when it is long,
// and names its next page beside it, as `replies@odata.nextLink`. The rest is read into the entry.
const withInnerLists = async (call: MarcelCall, entry: unknown, source: string): Promise<Result<unknown, DriveReaderError>> => {
  if (!isRecord(entry)) return ok(entry);
  let whole = entry;
  for (const key of Object.keys(entry).filter((name) => name.endsWith(NEXT_LINK))) {
    const url = cursorAt(entry, key);
    if (url === undefined) continue;
    const rest = await pagesFrom(call, { name: 'next-page', params: { url } }, source, itemsRead);
    if (!rest.ok) return rest;
    const list = key.slice(0, -NEXT_LINK.length);
    whole = {
      ...whole,
      [list]: [...entriesOf(entry[list]), ...rest.value.flat()],
    };
  }
  return ok(whole);
};

const withWholeEntries = async (call: MarcelCall, page: unknown, source: string): Promise<Result<unknown, DriveReaderError>> => {
  if (!isRecord(page)) return ok(page);
  const value: unknown[] = [];
  for (const entry of itemsOf(page)) {
    const whole = await withInnerLists(call, entry, source);
    if (!whole.ok) return whole;
    value.push(whole.value);
  }
  return ok({ ...page, value });
};

// Every page of a list, first to last, as `read` makes each one. One page refused is the whole read
// refused, never the pages before it: half a list reads as a list whose other half is gone.
export const everyPage = async <T>(call: MarcelCall, request: PageRequest, read: (page: unknown) => T): Promise<Result<ReadonlyArray<T>, DriveReaderError>> =>
  pagesFrom(call, request, request.name, async (page) => {
    const whole = await withWholeEntries(call, page, request.name);
    return whole.ok ? ok(read(whole.value)) : whole;
  });

// Every entry of a list, across its pages, as `parse` reads it. One it cannot read is passed over.
export const everyEntry = async <T>(call: MarcelCall, request: PageRequest, parse: (entry: unknown) => T | undefined): Promise<Result<ReadonlyArray<T>, DriveReaderError>> => {
  const pages = await everyPage(call, request, (page) => itemsOf(page).flatMap((entry) => parse(entry) ?? []));
  return pages.ok ? ok(pages.value.flat()) : pages;
};
