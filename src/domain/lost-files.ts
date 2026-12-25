import { withoutFrontMatter } from './front-matter.ts';
import { bareSubject } from './thread-subject.ts';
import { withTitles } from './mail-state.ts';
import type { MailboxState, RetryRecord, ThreadRecord } from './mail-state.ts';
import { MAX_CONVERSION_ATTEMPTS } from './retry-policy.ts';
import { parseJson } from './utilities/parse-json.ts';

// Version 0.3.0 gave up a file of a thread after three runs and dropped the entry of the thread. Two
// things on the disk still tell it: the card of the file, which holds the reason in place of a text, and
// the problem file of the run that gave it up.
export type LostFile = { readonly name: string; readonly reason: string };

// The line under the heading of a card. A reason of the source starts with one word, the kind of the
// error. What is no failure, as a file above the size limit, starts with other words.
const REFUSED = /^# (.*)\n\n(?:Carried(?: by .+)?|Pointed at) on [\w-]+\. ([\w-]+: [^\n]*)/;

export const lostOnCard = (card: string): LostFile | undefined => {
  const [, name, reason] = REFUSED.exec(withoutFrontMatter(card).trimStart()) ?? [];
  return name === undefined || reason === undefined ? undefined : { name, reason };
};

const CARD = /\/(?:_attachments|_linked)\/[^/]+\.md$/;

// The cards of a thread that can stand for a file that did not come. One that came is in its attachments.
export const cardsWithoutFile = (thread: ThreadRecord): ReadonlyArray<string> => {
  const came = new Set(thread.attachments);
  return (thread.files ?? []).filter((path) => CARD.test(path) && !came.has(path));
};

type Row = LostFile & { readonly place: string };

const rowOf = (line: string): ReadonlyArray<Row> => {
  const parsed = parseJson(line);
  if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) return [];
  const { list, place, item, message } = parsed.value as Readonly<Record<string, unknown>>;
  if (list !== 'given-up' || typeof place !== 'string' || typeof item !== 'string' || typeof message !== 'string') return [];
  return [{ place, name: item, reason: message }];
};

// The files that a problem file names as given up, each with the note of its thread. It also names a
// message whose list of files was refused, which has no card.
export const givenUpRows = (text: string): ReadonlyArray<Row> => text.split('\n').flatMap(rowOf);

// Version 0.3.0 read only the first page of a list of files and wrote down nothing of a next one. The page
// size of these lists is not documented. 10 is the smallest default page that Microsoft Graph
// documents for mail, so a list with fewer files was whole.
export const FIRST_PAGE = 10;

const CUT: LostFile = { name: 'its files', reason: `version 0.3.0 read only the first page of the list of files, and there are ${FIRST_PAGE} or more` };

// Whether the list of files of a message of this thread can have been cut. The pictures of the whole
// thread count for each message, since the thread does not say whose they are, and so do all files of a
// thread that keeps no messages. The thread keeps a picture one time however often its messages show it,
// and the note has a link for each time, so a picture counts as often as the `note` links to one.
export const cutList = (thread: ThreadRecord, note = ''): LostFile | undefined => {
  const most = thread.messages === undefined ? thread.attachments.length : Math.max(0, ...thread.messages.map((message) => message.attachments.length));
  const pictures = Math.max(thread.inlineImages.length, withoutFrontMatter(note).split('/_inline/').length - 1);
  return most + pictures >= FIRST_PAGE ? CUT : undefined;
};

// Before every day a run can have, so the next run asks.
const LONG_AGO = '1970-01-01';

type Threads = { readonly threads: Readonly<Record<string, ThreadRecord>>; readonly retry: Readonly<Record<string, RetryRecord>> };

// Each thread with a lost file gets an entry that is out of tries: the next run writes it again, and from
// then on it goes as for each other thread. An entry that the thread has already stays.
export const owingFiles = <S extends Threads>(state: S, lost: ReadonlyMap<string, LostFile>): S => {
  const owed = [...lost].map(([threadId, { name, reason }]) => {
    const file = state.threads[threadId]?.file ?? '';
    return [threadId, { attempts: MAX_CONVERSION_ATTEMPTS, reason: `${file}: ${name}: ${reason}`, asked: LONG_AGO }] as const;
  });
  const threads = Object.entries(state.threads).map(([threadId, thread]) => [threadId, lost.has(threadId) ? { ...thread, again: true as const } : thread] as const);
  return { ...state, threads: Object.fromEntries(threads), retry: { ...Object.fromEntries(owed), ...state.retry } };
};

// The mailbox names a thread by the subject it keeps for it.
export const mailboxOwingFiles = (state: MailboxState, lost: ReadonlyMap<string, LostFile>): MailboxState => {
  const titles = [...lost.keys()].flatMap((threadId) => {
    const subject = state.threads[threadId]?.subject;
    return subject === undefined ? [] : [[threadId, bareSubject(subject)] as const];
  });
  return withTitles(owingFiles(state, lost), Object.fromEntries(titles));
};
