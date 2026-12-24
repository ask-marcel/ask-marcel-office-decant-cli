import { htmlToText } from '../domain/html-text.ts';
import { parseNotebook, parseNotebookPage, parseNotebookSection } from '../domain/onenote.ts';
import { picturesLeft } from '../domain/notebook-pictures.ts';
import type { LostPicture } from '../domain/notebook-pictures.ts';
import type { Notebook, NotebookPage, NotebookSection, NotebookSite } from '../domain/onenote.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { canonicalCursor } from '../domain/utilities/graph-cursor.ts';
import type { NotebookReader, NotebookReaderError } from '../use-cases/ports/notebook-reader.ts';
import { textFrom } from './drive-reader-marcel.ts';
import type { GraphErrorShape, MarcelCall } from './drive-reader-marcel.ts';
import { listOf, readString } from './mail-reader-marcel.ts';

// A notebook lives under the signed-in user or under a SharePoint site, and the library has one
// family of commands for each: the same shapes, a `siteId` apart. The one gap is the rendering: a
// page of the user's own renders to markdown through the library, and a site page is answered as
// HTML only, which is read to text here with the same pass a calendar event's body gets.

const PAGE_SIZE = '100';

const routeOf = (notebook: Notebook): { readonly prefix: string; readonly scope: Record<string, string> } =>
  notebook.site === undefined ? { prefix: '', scope: {} } : { prefix: 'sharepoint-site-', scope: { siteId: notebook.site.id } };

const asSection = (entry: unknown): NotebookSection[] => {
  const section = parseNotebookSection(entry);
  return section === undefined ? [] : [section];
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isGraphError = (value: unknown): value is GraphErrorShape => isRecord(value) && typeof value['type'] === 'string' && typeof value['message'] === 'string';

// The words of a refusal, by the same kinds as any other answer of Microsoft 365.
const answerOf = (error: unknown): Pick<LostPicture, 'answer' | 'status'> => {
  if (!isGraphError(error)) return {};
  const read = textFrom(err(error));
  return read.ok ? {} : { answer: `${read.error.kind}: ${read.error.message}`, ...(error.status === undefined ? {} : { status: error.status }) };
};

const lostPicture = (entry: unknown): ReadonlyArray<LostPicture> => {
  if (!isRecord(entry) || entry['part'] !== 'picture') return [];
  const reason = entry['reason'];
  if (reason === 'too-large' || reason === 'not-a-picture') return [{ reason }];
  return [{ reason: 'refused', ...answerOf(entry['error']) }];
};

// The pictures the text of a page does not hold. The library names them in `missing` from 1.2.0 on;
// before it, only the addresses left in the text tell of them.
const lostPictures = (answer: unknown, text: string): ReadonlyArray<LostPicture> => {
  const missing = isRecord(answer) ? answer['missing'] : undefined;
  return Array.isArray(missing) ? missing.flatMap(lostPicture) : picturesLeft(text);
};

export const createNotebookReaderFromCall = (call: MarcelCall): NotebookReader => {
  const pagesOf = async (name: string, first: Record<string, string>): Promise<Result<ReadonlyArray<NotebookPage>, NotebookReaderError>> => {
    const found: NotebookPage[] = [];
    const seen = new Set<string>();
    let next: { readonly name: string; readonly params: Record<string, string> } | undefined = { name, params: first };
    while (next !== undefined) {
      const raw = await call(next.name, next.params);
      if (!raw.ok) return raw;
      found.push(
        ...listOf(raw.value).flatMap((entry: unknown) => {
          const page = parseNotebookPage(entry);
          return page === undefined ? [] : [page];
        })
      );
      const link = canonicalCursor(readString(raw.value, '@odata.nextLink'));
      next = link === undefined || seen.has(link) ? undefined : { name: 'next-page', params: { url: link } };
      if (link !== undefined) seen.add(link);
    }
    return ok(found);
  };

  // One site's notebooks. A site that refuses (a tenant that has hit OneNote's item limit answers
  // every read with a refusal) costs its own notebooks and not the listing, which is what a picker
  // drawn short is for.
  const siteNotebooks = async (site: NotebookSite): Promise<ReadonlyArray<Notebook>> => {
    const raw = await call('list-sharepoint-site-onenote-notebooks', { siteId: site.id });
    if (!raw.ok) return [];
    return listOf(raw.value).flatMap((entry: unknown) => {
      const notebook = parseNotebook(entry, site);
      return notebook === undefined ? [] : [notebook];
    });
  };

  return {
    listNotebooks: async (sites) => {
      const mine = await call('list-onenote-notebooks', {});
      if (!mine.ok) return mine;
      const own = listOf(mine.value).flatMap((entry: unknown) => {
        const notebook = parseNotebook(entry, undefined);
        return notebook === undefined ? [] : [notebook];
      });
      const theirs = await Promise.all(sites.map(siteNotebooks));
      return ok([...own, ...theirs.flat()]);
    },
    sections: async (notebook) => {
      const route = routeOf(notebook);
      const raw = await call(`list-${route.prefix}onenote-notebook-sections`, { ...route.scope, notebookId: notebook.id });
      return raw.ok ? ok(listOf(raw.value).flatMap(asSection)) : raw;
    },
    pages: async (notebook, sectionId) => {
      const route = routeOf(notebook);
      return pagesOf(`list-${route.prefix}onenote-section-pages`, { ...route.scope, onenoteSectionId: sectionId, top: PAGE_SIZE });
    },
    pageMarkdown: async (notebook, pageId, report) => {
      if (notebook.site === undefined) {
        const raw = await call('get-onenote-page-as-markdown', { onenotePageId: pageId });
        if (!raw.ok) return raw;
        const text = readString(raw.value, 'text') ?? '';
        for (const lost of lostPictures(raw.value, text)) report?.(lost);
        return ok(text);
      }
      const raw = await call('get-sharepoint-site-onenote-page-content', { siteId: notebook.site.id, onenotePageId: pageId });
      return raw.ok ? ok(htmlToText(readString(raw.value, 'text') ?? '')) : raw;
    },
  };
};
