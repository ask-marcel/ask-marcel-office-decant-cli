import type { MailMessage } from './mail-message.ts';
import type { ReportEntry } from './report.ts';
import type { UnresolvedMail } from './unresolved-mail.ts';
import { compareText } from './utilities/compare-text.ts';

// Version 0.3.0 let go of a new conversation when Microsoft refused its headers, and kept nothing of it.
// This is where the one search for such conversations stands: the folders read to their end, the folders
// it stopped in, and each message found that no thread of the copy holds and that no run asked for yet.
export type FoundMail = { readonly id: string; readonly conversationId: string; readonly received: string; readonly subject: string; readonly live: boolean };

// `next` is the page to go on from. `read` counts the messages of a read from a day, and is absent for a
// read that reaches everything.
export type SearchedFolder = { readonly id: string; readonly next?: string; readonly read?: number };

// `told` says that an earlier run asked for what it found, while a folder was still refused.
export type LostMailSearch = {
  readonly done: ReadonlyArray<string>;
  readonly at: ReadonlyArray<SearchedFolder>;
  readonly found: ReadonlyArray<FoundMail>;
  readonly told?: true;
};

// `lostMail` stands in a state that is still owed the search, and `lostMailSearched` in one that is not.
export type LostMailMark = { readonly lostMail?: LostMailSearch; readonly lostMailSearched?: true };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const textAt = (entry: Record<string, unknown>, key: string): string => {
  const value = entry[key];
  return typeof value === 'string' ? value : '';
};

const listOf = (raw: unknown): ReadonlyArray<unknown> => (Array.isArray(raw) ? raw : []);

const foundOf = (raw: unknown): ReadonlyArray<FoundMail> => {
  if (!isRecord(raw)) return [];
  const found = {
    id: textAt(raw, 'id'),
    conversationId: textAt(raw, 'conversationId'),
    received: textAt(raw, 'received'),
    subject: textAt(raw, 'subject'),
    live: raw['live'] === true,
  };
  return found.id === '' || found.conversationId === '' ? [] : [found];
};

const folderOf = (raw: unknown): ReadonlyArray<SearchedFolder> => {
  if (!isRecord(raw) || textAt(raw, 'id') === '') return [];
  const next = textAt(raw, 'next');
  return [{ id: textAt(raw, 'id'), ...(next === '' ? {} : { next }), ...(typeof raw['read'] === 'number' ? { read: raw['read'] } : {}) }];
};

export const parseLostMail = (raw: Record<string, unknown>): LostMailMark => {
  const search = raw['lostMail'];
  if (!isRecord(search)) return raw['lostMailSearched'] === true ? { lostMailSearched: true } : {};
  return {
    lostMail: {
      done: listOf(search['done']).filter((id): id is string => typeof id === 'string'),
      at: listOf(search['at']).flatMap(folderOf),
      found: listOf(search['found']).flatMap(foundOf),
      ...(search['told'] === true ? { told: true } : {}),
    },
  };
};

// A page of the search added to what was found: each message `isLost` answers for, and without the ones
// the page says were removed. A message the search read before is there one time.
export const withPage = (found: ReadonlyArray<FoundMail>, messages: ReadonlyArray<MailMessage>, isLost: (message: FoundMail) => boolean): ReadonlyArray<FoundMail> => {
  const byId = new Map(found.map((message) => [message.id, message]));
  for (const message of messages) {
    const { id, conversationId, received, subject } = message;
    const now = { id, conversationId, received, subject, live: message.flag === 'flagged' || message.isDraft === true };
    if (!message.isDeleted && conversationId !== '' && isLost(now)) byId.set(id, now);
    else byId.delete(id);
  }
  return [...byId.values()];
};

// What was found, as the conversations to ask for: each with its messages, the oldest first.
export const conversationsFound = (found: ReadonlyArray<FoundMail>): UnresolvedMail => {
  const conversations: Record<string, UnresolvedMail[string]> = {};
  const inOrder = found.toSorted((left, right) => compareText(left.received, right.received) || compareText(left.id, right.id));
  for (const { id, conversationId, received, subject, live } of inOrder) {
    const held = conversations[conversationId] ?? { messageIds: [], last: '', subject, live: false, reason: '' };
    conversations[conversationId] = { ...held, messageIds: [...held.messageIds, id], last: received, live: held.live || live };
  }
  return conversations;
};

const conversations = (count: number): string => (count === 1 ? '1 conversation was' : `${String(count)} conversations were`);

// `found` counts the conversations that were missing, `filed` those that the copy has now, and `waiting`
// those that the next runs ask for. One that is neither is not in the mailbox any more.
export type SearchCame = { readonly found: number; readonly filed: number; readonly waiting: number };

const cameTo = ({ found, filed, waiting }: SearchCame): string => {
  if (filed === found) return `${conversations(found)} missing, and the copy has ${found === 1 ? 'it' : 'them'} now.`;
  const missing = `${conversations(found)} missing, and the copy has ${String(filed)} of them now.`;
  if (waiting === 0) return missing;
  const others = filed + waiting === found ? 'the others' : `${String(waiting)} of them`;
  return `${missing} The next runs ask for ${others} again.`;
};

// What the search came to, for the reader of the run: said one time. `whole` says that it read each folder
// to its end: when it did not, what it says is of the folders that it read.
export const searchRemark = (came: SearchCame, whole: boolean): string => {
  const asked = 'Mailbox: looked one time for mail that version 0.3.0 did not copy.';
  const where = whole ? '' : ' In the folders that it read:';
  return `${asked}${where} ${came.found === 0 ? 'Nothing was missing.' : cameTo(came)}`;
};

// Why the search did not end in this run, as the report names it.
export const searchStopped = (folder: string, reason: string): ReportEntry => ({
  path: `the search for mail that is missing, folder ${folder}`,
  reason: `it stopped, and the next run goes on from there: ${reason}`,
});
