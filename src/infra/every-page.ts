import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { isBusyKind } from '../domain/retry-policy.ts';
import type { UnreadPart } from '../domain/unread-part.ts';
import { UNREAD_PART } from '../domain/unread-part.ts';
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
  // What a refused page of a list INSIDE an entry costs. Left out, the whole read: right for a list that is
  // one document, as the rows of a SharePoint list. With `entry`, that entry alone: it comes with the reason
  // beside it (`UNREAD_PART`), so its reader fails it and files the others.
  readonly innerRefusal?: 'entry';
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
type ReadEntry = (entry: unknown) => Promise<Result<unknown, DriveReaderError>>;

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

// How many entries in a row a busy service may refuse before the read asks for no more of their inner lists:
// each refused one costs its waits, and the ones not asked for are named as refused too.
const BUSY_IN_A_ROW = 3;

const unreadPart = (error: DriveReaderError): UnreadPart => ({ reason: error.message, busy: isBusyKind(error.kind) });

const hasInnerLists = (entry: unknown): boolean => isRecord(entry) && Object.keys(entry).some((name) => name.endsWith(NEXT_LINK) && cursorAt(entry, name) !== undefined);

// An entry whose inner list is refused comes with the reason, and the read goes on. A sign-in that ended
// refuses the read: each entry after it would be refused the same way.
const costingItself = (call: MarcelCall, source: string): ReadEntry => {
  let busy = 0;
  let last: UnreadPart | undefined;
  return async (entry) => {
    if (!hasInnerLists(entry)) return ok(entry);
    if (last !== undefined && busy >= BUSY_IN_A_ROW) return ok(Object.assign({}, entry, { [UNREAD_PART]: last }));
    const whole = await withInnerLists(call, entry, source);
    if (whole.ok || whole.error.kind === 'auth') return whole;
    last = unreadPart(whole.error);
    busy = last.busy ? busy + 1 : 0;
    return ok(Object.assign({}, entry, { [UNREAD_PART]: last }));
  };
};

const withWholeEntries = async (page: unknown, read: ReadEntry): Promise<Result<unknown, DriveReaderError>> => {
  if (!isRecord(page)) return ok(page);
  const value: unknown[] = [];
  for (const entry of itemsOf(page)) {
    const whole = await read(entry);
    if (!whole.ok) return whole;
    value.push(whole.value);
  }
  return ok({ ...page, value });
};

// Every page of a list, first to last, as `read` makes each one. One page refused is the whole read
// refused, never the pages before it: half a list reads as a list whose other half is gone.
export const everyPage = async <T>(call: MarcelCall, request: PageRequest, read: (page: unknown) => T): Promise<Result<ReadonlyArray<T>, DriveReaderError>> => {
  const readEntry: ReadEntry = request.innerRefusal === 'entry' ? costingItself(call, request.name) : async (entry) => withInnerLists(call, entry, request.name);
  return pagesFrom(call, request, request.name, async (page) => {
    const whole = await withWholeEntries(page, readEntry);
    return whole.ok ? ok(read(whole.value)) : whole;
  });
};

// Every entry of a list, across its pages, as `parse` reads it. One it cannot read is passed over.
export const everyEntry = async <T>(call: MarcelCall, request: PageRequest, parse: (entry: unknown) => T | undefined): Promise<Result<ReadonlyArray<T>, DriveReaderError>> => {
  const pages = await everyPage(call, request, (page) => itemsOf(page).flatMap((entry) => parse(entry) ?? []));
  return pages.ok ? ok(pages.value.flat()) : pages;
};
