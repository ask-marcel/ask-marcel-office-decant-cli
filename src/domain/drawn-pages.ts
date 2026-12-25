import { CALENDAR_NAME } from './calendar-state.ts';
import { CHATS_FOLDER } from './chat-state.ts';
import { CATEGORY_FOLDER } from './kb-category.ts';
import { MAILBOX_NAME } from './mail-state.ts';
import { PEOPLE_NAME } from './people-state.ts';

const { site, loop, onedrive, team, todo, plan } = CATEGORY_FOLDER;

// Each place where the tool draws a page from all the others, with `*` for a folder of any name. A task, a page of a notebook,
// a card or a meeting can have the title `_index` too, and its note is in another place.
const PLACES: ReadonlySet<string> = new Set([
  ...[MAILBOX_NAME, CHATS_FOLDER, `${CHATS_FOLDER}/*`, `${todo}/*`, ...[site, loop, onedrive, team].map((parted) => `${parted}/*/*`)].map((folder) => `${folder}/_index.md`),
  ...[MAILBOX_NAME, CHATS_FOLDER, CALENDAR_NAME, PEOPLE_NAME, ...Object.values(CATEGORY_FOLDER).map((kind) => `${kind}/*`)].map((folder) => `${folder}/_sync-report.md`),
  `${site}/*/_members.md`,
  `${plan}/*/_board.md`,
  `${PEOPLE_NAME}/_org-chart.md`,
]);

// `path`: from the folder of the knowledge base.
export const isDrawnPage = (path: string): boolean => {
  const segments = path.split('/');
  return PLACES.has(segments.map((segment, at) => (at === 0 || at === segments.length - 1 ? segment : '*')).join('/'));
};
