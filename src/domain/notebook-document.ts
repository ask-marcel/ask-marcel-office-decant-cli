import { renderFrontMatter, withFrontMatter } from './front-matter.ts';
import type { FrontMatterField } from './front-matter.ts';
import type { ListedPage } from './notebook-state.ts';

// `notebookId` is the Graph id of the notebook. Absent, the note does not name it.
export type RenderNotebookPageInput = {
  readonly entry: ListedPage;
  readonly notebook: string;
  readonly notebookId?: string;
  readonly markdown: string;
  // Said under the title when the note does not hold each picture of the page.
  readonly notice?: string;
  readonly syncedAt: string;
};

const stated = (value: string): string | undefined => (value.length > 0 ? value : undefined);

const fieldsOf = (input: RenderNotebookPageInput): ReadonlyArray<FrontMatterField> => [
  ['source', input.entry.page.webUrl.length > 0 ? input.entry.page.webUrl : `OneNote notebook ${input.notebook}`],
  ['notebook', input.notebook],
  ['section', input.entry.section.name],
  ['group', stated(input.entry.section.group)],
  ['title', input.entry.page.title],
  ['page_id', input.entry.page.id],
  ['section_id', input.entry.section.id],
  ['notebook_id', input.notebookId],
  ['created', stated(input.entry.page.created)],
  ['last_modified', stated(input.entry.page.lastModified)],
  ['synced_at', input.syncedAt],
];

// The page's text as the reader handed it over, under a heading of its own; a page that holds
// nothing is headed and no more.
const bodyOf = (input: RenderNotebookPageInput): string => {
  const said = input.markdown.trim();
  return [`# ${input.entry.page.title}`, ...(input.notice === undefined ? [] : ['', input.notice]), ...(said.length === 0 ? [] : ['', said])].join('\n');
};

export const renderNotebookPage = (input: RenderNotebookPageInput): string => withFrontMatter(renderFrontMatter(fieldsOf(input)), bodyOf(input));
