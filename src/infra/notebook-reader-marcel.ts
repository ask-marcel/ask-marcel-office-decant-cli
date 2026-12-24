import { htmlToText } from '../domain/html-text.ts';
import { parseNotebook, parseNotebookPage, parseNotebookSection } from '../domain/onenote.ts';
import { addressKindOf } from '../domain/address-kind.ts';
import { picturesLeft } from '../domain/notebook-pictures.ts';
import type { LostPicture } from '../domain/notebook-pictures.ts';
import type { Notebook, NotebookSite } from '../domain/onenote.ts';
import { err, ok } from '../domain/result.ts';
import type { NotebookReader, NotebookReaderError } from '../use-cases/ports/notebook-reader.ts';
import { textFrom } from './drive-reader-marcel.ts';
import type { GraphErrorShape, MarcelCall } from './drive-reader-marcel.ts';
import { everyEntry } from './every-page.ts';
import { readString } from './mail-reader-marcel.ts';

// A notebook lives under the signed-in user or under a SharePoint site, and the library has one
// family of commands for each: the same shapes, a `siteId` apart. The one gap is the rendering: a
// page of the user's own renders to markdown through the library, and a site page is answered as
// HTML only, which is read to text here with the same pass a calendar event's body gets.

const PAGE_SIZE = '100';

const routeOf = (notebook: Notebook): { readonly prefix: string; readonly scope: Record<string, string> } =>
  notebook.site === undefined ? { prefix: '', scope: {} } : { prefix: 'sharepoint-site-', scope: { siteId: notebook.site.id } };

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

// A OneDrive that never held a notebook answers 404. The notebooks of the person come from the person's own list
// all the same, so nothing is missing.
const hasNoNotebooks = (site: { readonly webUrl?: string }, error: NotebookReaderError): boolean =>
  error.kind === 'permanent' && error.status === 404 && addressKindOf(site.webUrl ?? '') === 'onedrive';

export const createNotebookReaderFromCall = (call: MarcelCall): NotebookReader => {
  // One site's notebooks. A site that refuses (a tenant that has hit OneNote's item limit answers
  // every read with a refusal) costs its own notebooks and not the listing, which is what a picker
  // drawn short is for.
  const siteNotebooks = async (site: NotebookSite & { readonly webUrl?: string }, refused: Parameters<NotebookReader['listNotebooks']>[1]): Promise<ReadonlyArray<Notebook>> => {
    const listed = await everyEntry(call, { name: 'list-sharepoint-site-onenote-notebooks', params: { siteId: site.id } }, (entry) => parseNotebook(entry, site));
    if (!listed.ok && !hasNoNotebooks(site, listed.error)) refused?.(site, listed.error);
    return listed.ok ? listed.value : [];
  };

  return {
    listNotebooks: async (sites, refused) => {
      const own = await everyEntry(call, { name: 'list-onenote-notebooks', params: {} }, (entry) => parseNotebook(entry, undefined));
      if (!own.ok) return own;
      const theirs = await Promise.all(sites.map(async (site) => siteNotebooks(site, refused)));
      return ok([...own.value, ...theirs.flat()]);
    },
    sections: async (notebook) => {
      const route = routeOf(notebook);
      return everyEntry(call, { name: `list-${route.prefix}onenote-notebook-sections`, params: { ...route.scope, notebookId: notebook.id } }, parseNotebookSection);
    },
    pages: async (notebook, sectionId) => {
      const route = routeOf(notebook);
      const params = { ...route.scope, onenoteSectionId: sectionId, top: PAGE_SIZE };
      return everyEntry(call, { name: `list-${route.prefix}onenote-section-pages`, params }, parseNotebookPage);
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
