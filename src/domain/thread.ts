import type { Correspondent, MailMessage } from './mail-message.ts';
import { isPostRef } from './group-thread.ts';
import { bareSubject } from './thread-subject.ts';
import { joinLine, withoutJoinBlocks } from './join-block.ts';
import { unwrapSafelinks } from './safelink.ts';
import { timeIn } from './zoned-day.ts';
import { flagWord, inReceivedOrder } from './mail-message.ts';
import { compareText } from './utilities/compare-text.ts';
import { QUOTED_PART_MARKER, asQuote, splitQuoted } from './quoted-part.ts';

export type ThreadPart = {
  readonly message: MailMessage;
  readonly body: string;
};

export type Thread = {
  readonly subject: string;
  readonly parts: ReadonlyArray<ThreadPart>;
  // The name of each mail folder by its id, for the line under each heading. Absent for a group
  // inbox, which has no folders.
  readonly folders?: Readonly<Record<string, string>>;
};

// The subject a thread is known by, with the markers saying how its mail travelled taken off. The
// stripping itself lives in `thread-subject.ts` and is shared with the folder name: a heading and a
// path that disagreed about what counts as a marker would leave a Chinese thread reading
// `# 回复: Kick-off` inside a folder called `kick-off`.
export const threadTitle = (subject: string): string => {
  const bare = bareSubject(subject);
  return bare.length === 0 ? 'No subject' : bare;
};

const nameOf = (who: Correspondent | undefined): string => who?.name ?? 'Unknown sender';

const listed = (label: string, who: ReadonlyArray<Correspondent>): ReadonlyArray<string> => (who.length === 0 ? [] : [`${label} ${who.map((one) => one.name).join(', ')}`]);

// To and Cc apart, the way the mail itself shows them. A mail with nobody in either went to Bcc
// alone, a notice sent to many, and says so: a heading that said nothing left a search for whom it
// reached with nothing to find. A post in a group inbox keeps no lists at all, the group being its
// whole audience, and names nobody.
const recipients = (message: MailMessage): string => {
  const lists = [...listed('to', message.to), ...listed('cc', message.cc ?? [])];
  if (lists.length > 0) return ` ${lists.join('; ')}`;
  return message.cc === undefined ? '' : ' to (no visible recipients)';
};

// Told where the mailbox lives, not sliced off the raw UTC string. The folder the thread sits in is
// already counted in that zone, so a UTC heading disagreed with its own path by the offset, and
// with the clock the reader has their mail open on. Bare, with no zone marker, because it is the
// human-facing stamp and matches what Outlook shows; the front matter keeps UTC with its `Z` for
// anything reading the file rather than the reader.
const heading = (part: ThreadPart, timezone: string): string => `## ${timeIn(part.message.received, timezone)} — ${nameOf(part.message.from)}${recipients(part.message)}`;

// The converter opens every message with a `**Subject:** / **From:** / **To:** / **Date:**` block.
// The section heading above already says who wrote to whom and when, and the subject is the title
// of the file, so those lines are dropped rather than repeated ten times in one conversation.
const MAIL_HEADER_LINE = /^\*\*(Subject|From|To|Cc|Bcc|Date|Sent):\*\*/;

const isHeaderOrBlank = (line: string): boolean => MAIL_HEADER_LINE.test(line) || line.trim().length === 0;

export const withoutMailHeaders = (body: string): string => {
  const lines = body.split('\n');
  const start = lines.findIndex((line) => !isHeaderOrBlank(line));
  return start < 0 ? '' : lines.slice(start).join('\n');
};

// What `convert-mail-to-markdown` leaves standing where it dropped a quoted chain. It is a note to
// whoever ran the converter, not part of the message, and it repeats once per reply down a long
// thread. The third literal from the library that domain code leans on, after `**Attachments:**`
// and `[inline image: `; a reword upstream costs this cleanup and never the body itself.
//
// A whole line at a time, and only a line that IS the note. Taking the note alone would leave the
// `>` behind when the converter has quoted its own note inside a forward, which reads as a message
// somebody sent empty; and matching the phrase anywhere would eat a sentence about quoted chains.
const QUOTED_MARKER_LINE = /^[>\s]*_?\\?\[Quoted reply chain removed\b.*$/;

// Taking a line out leaves the blank lines that surrounded it next to each other, so a paragraph
// break becomes a gap. Runs are closed back up to one blank line.
const WIDENED_GAP = /\n{3,}/g;

export const withoutQuotedMarker = (body: string): string =>
  body
    .split('\n')
    .filter((line) => !QUOTED_MARKER_LINE.test(line))
    .join('\n')
    .replace(WIDENED_GAP, '\n\n')
    .trim();

// What the sender wrote. Safelinks come off here rather than in the body rewriting, so every section
// of every thread gets it whatever route the body took to arrive. The join block of an invitation
// leaves its link to join on one line, or stays whole when it holds no link that the block reader knows.
const ownTextOf = (own: string): string => withoutJoinBlocks(unwrapSafelinks(withoutQuotedMarker(withoutMailHeaders(own))), joinLine).trim();

// The own text, then the marker and the quoted part as the mail had it: its header lines say who wrote
// a forwarded mail, so none of the cleaning of the own text touches it. A forward with nothing of its
// own opens on the marker, since the chain below it is its body.
const bodyOf = (part: ThreadPart): string => {
  const { own, quoted } = splitQuoted(part.body);
  const text = ownTextOf(own);
  if (quoted.length > 0) return [text, QUOTED_PART_MARKER, asQuote(quoted)].filter((block) => block.length > 0).join('\n\n');
  return text.length === 0 ? '_This message had no readable body._' : text;
};

const addresses = (who: ReadonlyArray<Correspondent>): string =>
  who
    .map((one) => one.address)
    .filter((address) => address.length > 0)
    .join(', ');

// Nearly every message is of normal importance, so only the two that stand out are written.
const standsOut = (importance: string | undefined): string => (importance === 'high' || importance === 'low' ? importance : '');

// One part of the line, or nothing when the message has no value for it.
const fact = (label: string, value: string): string => (value.length === 0 ? '' : `${label} ${value}`);

// What a search finds a message by, on one line under its heading: the addresses the heading leaves
// out, the folder the message sits in, whether it went out at all, and how it is marked. A part with
// nothing in it is left out, and a message with nothing to say gets no line.
const factsOf = (message: MailMessage, folder: string): string =>
  [
    fact('from', message.from?.address ?? ''),
    fact('to', addresses(message.to)),
    fact('cc', addresses(message.cc ?? [])),
    fact('folder', folder),
    // A draft reads like the mail beside it, so the line says that nobody received it.
    message.isDraft === true ? 'not sent' : '',
    // Nearly every mail was read, so only the one still waiting is written.
    message.isRead === false ? 'unread' : '',
    fact('flag', flagWord(message.flag)),
    fact('importance', standsOut(message.importance)),
    fact('categories', (message.categories ?? []).join(', ')),
  ]
    .filter((part) => part.length > 0)
    .join(' · ');

const id = (label: string, value: string): string => (value.length === 0 ? '' : `${label} \`${value}\``);

// The ids to act on one mail with: the Graph id, the Message-ID that stays when the mail moves, and
// where Outlook opens it. A post of a group inbox has only the first, which its rows in the change
// file name. A mail with none of the last two gets no line.
const idsOf = (message: MailMessage): string => {
  const internetMessageId = message.internetMessageId ?? '';
  const webLink = message.webLink ?? '';
  if (internetMessageId.length === 0 && webLink.length === 0 && !isPostRef(message.id)) return '';
  return [id('message_id', message.id), id('internet_message_id', internetMessageId), id('web_link', webLink)].filter((part) => part.length > 0).join(' · ');
};

const section = (part: ThreadPart, timezone: string, folders: Readonly<Record<string, string>>): string => {
  const lines = [factsOf(part.message, folders[part.message.folderId ?? ''] ?? ''), idsOf(part.message)].filter((line) => line.length > 0);
  return [heading(part, timezone), ...lines, bodyOf(part)].join('\n\n');
};

// One file holds the whole conversation, oldest message first, each under its own heading. Each
// message keeps what it quoted below the marker, so a section can repeat what an earlier one said: a
// forward of a chain the mailbox never held has its content there and nowhere else.
export const renderThread = (thread: Thread, timezone: string): string => {
  const order = new Map(inReceivedOrder(thread.parts.map((part) => part.message)).map((message, index) => [message.id, index]));
  const ordered = [...thread.parts].sort((left, right) => (order.get(left.message.id) ?? 0) - (order.get(right.message.id) ?? 0));
  return [`# ${threadTitle(thread.subject)}`, ...ordered.map((part) => section(part, timezone, thread.folders ?? {}))].join('\n\n');
};

// Name and address both, in the shape mail itself uses. The headings name people the way a reader
// says them, so this list is the one place the addresses live: without it a thread names eleven
// people and gives no way to write to any of them, which is most of what a reader wants a
// conversation for. Deduplicated on the pair, since one person writing from two addresses is two
// ways to reach them and worth keeping apart.
const asWritten = (who: Correspondent): string => (who.address.length === 0 ? who.name : `${who.name} <${who.address}>`);

export const participantsOf = (parts: ReadonlyArray<ThreadPart>): ReadonlyArray<string> => {
  const everyone = parts.flatMap((part) => [...(part.message.from === undefined ? [] : [part.message.from]), ...part.message.to, ...(part.message.cc ?? [])]);
  return [...new Set(everyone.map(asWritten))].sort(compareText);
};
