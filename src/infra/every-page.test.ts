import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { DriveReaderError } from '../use-cases/ports/drive-reader.ts';
import type { MarcelCall } from './drive-reader-marcel.ts';
import { MOST_PAGES, everyEntry, everyPage } from './every-page.ts';

type Asked = { readonly name: string; readonly params: Record<string, string> };

const GRAPH = 'https://graph.microsoft.com/v1.0';

const BUSY: Result<never, DriveReaderError> = err({
  kind: 'throttled',
  message: 'Graph is busy',
});

// Answers a cursor by its address, and any other request with `first`.
const graphOf = (first: unknown, cursors: Readonly<Record<string, Result<unknown, DriveReaderError>>>): { readonly call: MarcelCall; readonly asked: Asked[] } => {
  const asked: Asked[] = [];
  const call: MarcelCall = async (name, params) => {
    asked.push({ name, params });
    return name === 'next-page' ? (cursors[params['url'] ?? ''] ?? BUSY) : ok(first);
  };
  return { call, asked };
};

const idOf = (entry: unknown): string | undefined => (typeof entry === 'object' && entry !== null && 'id' in entry ? String(entry.id) : undefined);

const LISTED = { name: 'list-things', params: { of: 'me' } };

describe('reading a list of Graph to its last page', () => {
  it('each page is asked for by the link of the page before, with its dollar signs back, and the entries come in order', async () => {
    const { call, asked } = graphOf(
      {
        value: [{ id: 'a' }, { id: 'b' }],
        '@odata.nextLink': `${GRAPH}/p?%24skip=2`,
      },
      {
        [`${GRAPH}/p?$skip=2`]: ok({
          value: [{ id: 'c' }],
          '@odata.nextLink': `${GRAPH}/p?$skip=3`,
        }),
        [`${GRAPH}/p?$skip=3`]: ok({ value: [{ noId: true }, { id: 'd' }] }),
      }
    );

    expect(await everyEntry(call, { ...LISTED, onward: { top: '50' } }, idOf)).toEqual({ ok: true, value: ['a', 'b', 'c', 'd'] });
    expect(asked).toEqual([
      LISTED,
      { name: 'next-page', params: { url: `${GRAPH}/p?$skip=2`, top: '50' } },
      { name: 'next-page', params: { url: `${GRAPH}/p?$skip=3`, top: '50' } },
    ]);
  });

  it('a later page that is refused is the whole read refused, never the pages before it', async () => {
    const { call } = graphOf({ value: [{ id: 'a' }], '@odata.nextLink': `${GRAPH}/gone` }, {});

    expect(await everyEntry(call, LISTED, idOf)).toEqual(BUSY);
  });

  it('an answer that is no list gives no entry', async () => {
    expect(await everyEntry(graphOf(undefined, {}).call, LISTED, idOf)).toEqual({ ok: true, value: [] });
    expect(await everyEntry(graphOf({ value: 'none', '@odata.nextLink': 3 }, {}).call, LISTED, idOf)).toEqual({ ok: true, value: [] });
  });

  it('pages with no end are refused at a limit that the refusal names, and a list just as long as the limit is read', async () => {
    const pagesUpTo = (last: number): MarcelCall => {
      let page = 0;
      return async () => {
        page += 1;
        return ok(
          page < last
            ? {
                value: [{ id: 'a' }],
                '@odata.nextLink': `${GRAPH}/p?$skip=${page}`,
              }
            : { value: [{ id: 'a' }] }
        );
      };
    };

    const whole = await everyEntry(pagesUpTo(MOST_PAGES), LISTED, idOf);
    expect(whole.ok && whole.value.length).toBe(MOST_PAGES);
    expect(await everyEntry(pagesUpTo(Number.POSITIVE_INFINITY), LISTED, idOf)).toEqual({
      ok: false,
      error: {
        kind: 'permanent',
        message: 'the list did not end after 10000 pages (list-things)',
      },
    });
  });

  // Graph gives the first replies of a post inside the post, and a link to the rest beside them.
  it('a list inside an entry is read to its last page too, and refused with its entry when a page is', async () => {
    const post = {
      id: 'a',
      replies: [{ id: 'r1' }],
      'replies@odata.nextLink': `${GRAPH}/r?%24skip=1`,
      'other@odata.nextLink': null,
    };
    const rest = {
      [`${GRAPH}/r?$skip=1`]: ok({
        value: [{ id: 'r2' }],
        '@odata.nextLink': `${GRAPH}/r?$skip=2`,
      }),
      [`${GRAPH}/r?$skip=2`]: ok({ value: [{ id: 'r3' }] }),
    };

    const read = await everyPage(graphOf({ value: ['text', post], more: 1 }, rest).call, LISTED, (page) => page);

    expect(read).toEqual({
      ok: true,
      value: [
        {
          value: ['text', { ...post, replies: [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }] }],
          more: 1,
        },
      ],
    });
    expect(await everyPage(graphOf({ value: [post] }, {}).call, LISTED, (page) => page)).toEqual(BUSY);
  });

  it('an inner list with no entry beside its link is read from the link', async () => {
    const { call } = graphOf({ value: [{ id: 'a', 'replies@odata.nextLink': `${GRAPH}/r` }] }, { [`${GRAPH}/r`]: ok({ value: [{ id: 'r1' }] }) });

    const read = await everyEntry(call, LISTED, (entry) => entry as { replies: unknown });

    expect(read.ok && read.value[0]?.replies).toEqual([{ id: 'r1' }]);
  });
});
