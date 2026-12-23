import { htmlToText } from '../domain/html-text.ts';
import { parseNotebook, parseNotebookPage, parseNotebookSection } from '../domain/onenote.ts';
import type { Notebook, NotebookSite } from '../domain/onenote.ts';
import { ok } from '../domain/result.ts';
import type { NotebookReader } from '../use-cases/ports/notebook-reader.ts';
import type { MarcelCall } from './drive-reader-marcel.ts';
import { everyEntry } from './every-page.ts';
import { readString } from './mail-reader-marcel.ts';

// A notebook lives under the signed-in user or under a SharePoint site, and the library has one
// family of commands for each: the same shapes, a `siteId` apart. The one gap is the rendering: a
// page of the user's own renders to markdown through the library, and a site page is answered as
// HTML only, which is read to text here with the same pass a calendar event's body gets.

const PAGE_SIZE = '100';

const routeOf = (notebook: Notebook): { readonly prefix: string; readonly scope: Record<string, string> } =>
  notebook.site === undefined ? { prefix: '', scope: {} } : { prefix: 'sharepoint-site-', scope: { siteId: notebook.site.id } };

export const createNotebookReaderFromCall = (call: MarcelCall): NotebookReader => {
  // One site's notebooks. A site that refuses (a tenant that has hit OneNote's item limit answers
  // every read with a refusal) costs its own notebooks and not the listing, which is what a picker
  // drawn short is for.
  const siteNotebooks = async (site: NotebookSite): Promise<ReadonlyArray<Notebook>> => {
    const listed = await everyEntry(call, { name: 'list-sharepoint-site-onenote-notebooks', params: { siteId: site.id } }, (entry) => parseNotebook(entry, site));
    return listed.ok ? listed.value : [];
  };

  return {
    listNotebooks: async (sites) => {
      const own = await everyEntry(call, { name: 'list-onenote-notebooks', params: {} }, (entry) => parseNotebook(entry, undefined));
      if (!own.ok) return own;
      const theirs = await Promise.all(sites.map(siteNotebooks));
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
    pageMarkdown: async (notebook, pageId) => {
      if (notebook.site === undefined) {
        const raw = await call('get-onenote-page-as-markdown', { onenotePageId: pageId });
        return raw.ok ? ok(readString(raw.value, 'text') ?? '') : raw;
      }
      const raw = await call('get-sharepoint-site-onenote-page-content', { siteId: notebook.site.id, onenotePageId: pageId });
      return raw.ok ? ok(htmlToText(readString(raw.value, 'text') ?? '')) : raw;
    },
  };
};
