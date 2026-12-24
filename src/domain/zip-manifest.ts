import { NO_TEXT_NOTE } from './kb-document.ts';
import { cutArchiveReason } from './report.ts';

// What an archive holds, as one document a reader opens instead of unzipping. Every member is
// listed with the text read out of it, so an archive of forty photographs reads as a contact sheet:
// the text sits in one place with the rest of the archive around it, rather than scattered across
// forty files that have to be opened one at a time to find which one shows the rack label.
export type ArchiveMember = { readonly path: string; readonly text?: string; readonly note?: string };

// Enough to recognise a member by, not enough to reproduce it. The member's own file holds the rest,
// and a manifest whose lines wrap is no longer a list.
const LINE_LIMIT = 120;

const WHITESPACE = /\s+/g;

const oneLine = (text: string): string => text.replace(WHITESPACE, ' ').trim();

const summaryOf = (member: ArchiveMember): string => {
  const said = oneLine(member.text ?? member.note ?? '');
  if (said.length === 0) return '';
  return said.length <= LINE_LIMIT ? ` — ${said}` : ` — ${said.slice(0, LINE_LIMIT)}…`;
};

const countOf = (members: ReadonlyArray<ArchiveMember>): string => (members.length === 0 ? 'No files.' : `${members.length} files.`);

// The blank line belongs to the list, not to the count: an archive holding nothing would otherwise
// end on a separator with nothing after it.
const listOf = (members: ReadonlyArray<ArchiveMember>): ReadonlyArray<string> =>
  members.length === 0 ? [] : ['', ...members.map((member) => `- ${member.path}${summaryOf(member)}`)];

// What the library left in an archive it read in part, when it says how many files the archive holds.
const cutOf = (members: ReadonlyArray<ArchiveMember>, total: number | undefined): ReadonlyArray<string> =>
  total === undefined ? [] : [`${cutArchiveReason(members.length, total)}.`];

export const renderZipManifest = (name: string, members: ReadonlyArray<ArchiveMember>, total?: number): string =>
  [`# ${name}`, '', countOf(members), ...cutOf(members, total), ...listOf(members), ''].join('\n');

// The whole text of an archive as one note, for one that is kept where nothing unpacks it.
export const renderZipText = (members: ReadonlyArray<ArchiveMember>, total?: number): string =>
  [
    [countOf(members), ...cutOf(members, total)].join('\n'),
    ...members.map((member) => {
      const said = (member.text ?? member.note ?? '').trim();
      return `## ${member.path}\n\n${said.length === 0 ? NO_TEXT_NOTE : said}`;
    }),
  ].join('\n\n');
