import { parseListColumn, parseListItem, parseSharePointList } from '../domain/sharepoint-list.ts';
import type { ListReader } from '../use-cases/ports/list-reader.ts';
import type { MarcelCall } from './drive-reader-marcel.ts';
import { everyEntry } from './every-page.ts';

// Three commands over the shared call, each read to its last page. The rows are asked for with their
// fields expanded, which is the only way the cells travel.
const PAGE_SIZE = '200';

const FIELDS = 'fields';

export const createListReaderFromCall = (call: MarcelCall): ListReader => ({
  lists: (siteId) => everyEntry(call, { name: 'list-sharepoint-site-lists', params: { siteId, top: PAGE_SIZE } }, parseSharePointList),
  // Graph ignores a page size for the columns.
  columns: (siteId, listId) => everyEntry(call, { name: 'list-sharepoint-list-columns', params: { siteId, listId } }, parseListColumn),
  rows: (siteId, listId) => everyEntry(call, { name: 'list-sharepoint-site-list-items', params: { siteId, listId, expand: FIELDS, top: PAGE_SIZE } }, parseListItem),
});
