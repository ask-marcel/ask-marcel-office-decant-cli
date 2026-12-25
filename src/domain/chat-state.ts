import { chatFolderName, chatName } from './chat.ts';
import type { Chat, ChatKind } from './chat.ts';
import type { DayMessages } from './chat-document.ts';
import type { ChatMessage } from './chat-message.ts';
import { idHash } from './kb-path.ts';
import { contentMark } from './item-change.ts';
import { picturesMarkOf } from './brought-pictures.ts';
import type { PicturesMark } from './brought-pictures.ts';
import { carriedMarkOf } from './mended-notes.ts';
import type { CarriedMark } from './mended-notes.ts';
import { pruneMarkOf, prunedAway } from './prune-mark.ts';
import type { PruneMark } from './prune-mark.ts';
import { againOf } from './repair-mark.ts';
import type { Mark } from './repair-mark.ts';
import type { Result } from './result.ts';
import { err, ok } from './result.ts';
import { isLeftAlone, parseAttempts } from './retry-ledger.ts';
import type { Attempt, Attempts } from './retry-ledger.ts';
import { MAX_CONVERSION_ATTEMPTS } from './retry-policy.ts';
import { isBefore, widens } from './sync-window.ts';
import { compareText } from './utilities/compare-text.ts';
import { parseCuts, unknownZones } from './zone-cuts.ts';
import type { ZoneCut } from './zone-cuts.ts';
import { dayBefore } from './zoned-day.ts';

export const CHATS_STATE_VERSION = 1;

// The chats are one source, the way the mailbox is: one folder, one state, one report.
export const CHATS_FOLDER = 'Chats';
export const CHATS_SOURCE = { kind: 'chats', id: 'chats', name: 'Chats' } as const;

// One day of a chat already written. `hash` is of the messages the note was made from, so a day read
// again with nothing changed is not written again; it is empty when a file or a picture of the day did
// not arrive, which is what has the day made again. `held` is every file the day keeps beside its
// note, and `links` and `versions` are what the linked files were named and pulled at. `ids` is a mark
// of each message of the note, by its id, which the rows of the change file compare: absent from a
// day written before the rows.
export type DayRecord = {
  readonly file: string;
  readonly hash: string;
  readonly messages: number;
  readonly held?: ReadonlyArray<string>;
  readonly links?: Readonly<Record<string, string>>;
  readonly versions?: Readonly<Record<string, string>>;
  readonly ids?: Readonly<Record<string, string>>;
  // A repair of what an older version left writes this again, and did not yet. It counts only while the day waits for a file, and
  // the record of a written note has none.
  readonly again?: Mark;
};

// One chat already filed. The folder is kept as first given, whatever the chat is renamed to, and the
// name follows the chat. `since` is the day the chat was read back to, absent when it was read whole.
export type ChatRecord = {
  readonly name: string;
  readonly folder: string;
  readonly kind: ChatKind;
  readonly lastMessageAt: string;
  readonly since?: string;
  // The changes of the zone since the chat was first filed, absent when there was none.
  readonly cuts?: ReadonlyArray<ZoneCut>;
  readonly days: Readonly<Record<string, DayRecord>>;
  // The days whose note the disk refused in the last read, whether they had a note before or not: the
  // next run reads the chat back to them. Absent when there is none.
  readonly owed?: ReadonlyArray<string>;
};

// Every chat, or the chats named one by one, by id.
export type Follow = 'all' | ReadonlyArray<string>;

export type ChatsState = {
  readonly version: typeof CHATS_STATE_VERSION;
  readonly source: typeof CHATS_SOURCE;
  readonly lastRun: string;
  readonly follow: Follow;
  // The last run got a list that Teams cut short, and named it. The runs after it only log it.
  readonly listCut?: true;
  // The zone that the days are counted in before the first cut of each chat. Absent from a state of an
  // earlier version, which counted in the zone that the knowledge base kept.
  readonly zone?: string;
  readonly chats: Readonly<Record<string, ChatRecord>>;
  // The chats a read left unfinished, by chat id, three runs at most on the same last message.
  readonly retry?: Attempts;
} & PruneMark &
  PicturesMark &
  CarriedMark;

export type ChatsStateError = { readonly kind: 'malformed'; readonly message: string };

// The zones that the days of the chats were counted in and that this system does not know. Counted as UTC
// instead, a message would land under another day, in two notes or in none.
export const unknownChatZones = (state: ChatsState): ReadonlyArray<string> =>
  unknownZones([...(state.zone === undefined ? [] : [state.zone]), ...Object.values(state.chats).flatMap((chat) => (chat.cuts ?? []).map((cut) => cut.zone))]);

export const emptyChatsState = (): ChatsState => ({ version: CHATS_STATE_VERSION, source: CHATS_SOURCE, lastRun: '', follow: [], chats: {} });

export const serializeChatsState = (state: ChatsState): string => `${JSON.stringify(state, undefined, 2)}\n`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const readString = (record: Record<string, unknown>, key: string): string | undefined => {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
};

const stringsOf = (raw: unknown): ReadonlyArray<string> => (Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : []);

const namesOf = (raw: unknown): Readonly<Record<string, string>> =>
  isRecord(raw) ? Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};

const recordsOf = <T>(raw: unknown, parse: (entry: Record<string, unknown>) => T): Readonly<Record<string, T>> =>
  isRecord(raw) ? Object.fromEntries(Object.entries(raw).flatMap(([key, entry]) => (isRecord(entry) ? [[key, parse(entry)] as const] : []))) : {};

const dayOf = (entry: Record<string, unknown>): DayRecord => ({
  file: readString(entry, 'file') ?? '',
  hash: readString(entry, 'hash') ?? '',
  messages: typeof entry['messages'] === 'number' ? entry['messages'] : 0,
  held: stringsOf(entry['held']),
  links: namesOf(entry['links']),
  versions: namesOf(entry['versions']),
  ...(isRecord(entry['ids']) ? { ids: namesOf(entry['ids']) } : {}),
  ...(readString(entry, 'hash') ? {} : againOf(entry)),
});

const KINDS: ReadonlyArray<ChatKind> = ['oneOnOne', 'group', 'meeting'];

const kindOf = (raw: string | undefined): ChatKind => KINDS.find((kind) => kind === raw) ?? 'group';

const chatOf = (entry: Record<string, unknown>): ChatRecord => {
  const since = readString(entry, 'since');
  const cuts = parseCuts(entry['cuts']);
  const owed = stringsOf(entry['owed']);
  return {
    name: readString(entry, 'name') ?? '',
    folder: readString(entry, 'folder') ?? '',
    kind: kindOf(readString(entry, 'kind')),
    lastMessageAt: readString(entry, 'lastMessageAt') ?? '',
    ...(since === undefined ? {} : { since }),
    ...(cuts.length === 0 ? {} : { cuts }),
    days: recordsOf(entry['days'], dayOf),
    ...(owed.length === 0 ? {} : { owed }),
  };
};

// How the reason of a chat starts whose messages could not be read, in this version and in 0.3.0.
export const CHAT_UNREAD = 'its messages could not be read: ';

const wasRefused = (attempt: Attempt | undefined): attempt is Attempt => attempt?.reason.startsWith(CHAT_UNREAD) === true;

// The tries of a file or a picture that a refused read leaves as they were, one short of the last at
// most: a chat out of tries is not read, and a refused one is asked for on each run.
const triesLeft = (attempt: Attempt): number => Math.min(attempt.attempts, MAX_CONVERSION_ATTEMPTS - 1);

// Version 0.3.0 counted a refused read as a try, and gave the chat up after three. The next run asks for
// such a chat again.
const withoutLostChats = (retry: Attempts | undefined): Attempts | undefined =>
  retry === undefined
    ? undefined
    : Object.fromEntries(Object.entries(retry).map(([id, attempt]) => [id, wasRefused(attempt) ? { ...attempt, attempts: triesLeft(attempt) } : attempt]));

// A state written by a version of ask-marcel-office-sync that kept it another way is not read as this one: the run
// starts over in memory and leaves the file as it is.
export const parseChatsState = (raw: unknown): Result<ChatsState, ChatsStateError> => {
  if (!isRecord(raw) || raw['version'] !== CHATS_STATE_VERSION) return err({ kind: 'malformed', message: 'not a chats state of this version' });
  const retry = withoutLostChats(parseAttempts(raw['retry']));
  const zone = readString(raw, 'zone');
  return ok({
    version: CHATS_STATE_VERSION,
    source: CHATS_SOURCE,
    lastRun: readString(raw, 'lastRun') ?? '',
    follow: raw['follow'] === 'all' ? 'all' : stringsOf(raw['follow']),
    ...(raw['listCut'] === true ? { listCut: true as const } : {}),
    ...(zone === undefined ? {} : { zone }),
    chats: recordsOf(raw['chats'], chatOf),
    ...(retry === undefined ? {} : { retry }),
    ...pruneMarkOf(raw),
    ...picturesMarkOf(raw),
    ...carriedMarkOf(raw),
  });
};

// What a run asks for is added to what the runs before it asked for: every chat stays every chat, and
// a chat named now joins the ones named before.
export const following = (state: ChatsState, asked: Follow | undefined): ChatsState => {
  if (asked === undefined || state.follow === 'all') return state;
  return { ...state, follow: asked === 'all' ? 'all' : [...new Set([...state.follow, ...asked])] };
};

// Whether a list that was cut short leaves out a chat this person follows, as far as anybody can know.
export const missesFollowed = (state: ChatsState, listed: ReadonlyArray<Chat>): boolean =>
  state.follow === 'all' || state.follow.some((id) => !listed.some((chat) => chat.id === id));

export const withListCut = (state: ChatsState, cut: boolean): ChatsState => {
  const { listCut, ...rest } = state;
  if (cut) return { ...rest, listCut: true };
  return listCut === undefined ? state : rest;
};

const isFollowed = (state: ChatsState, chat: Chat): boolean => state.follow === 'all' || state.follow.includes(chat.id);

// One chat to read: the folder it is filed in, and the day its messages are asked from, absent when
// the whole chat is. `once` asks with one call and no wait, for a chat that was refused run after run.
export type ChatRead = { readonly chat: Chat; readonly folder: string; readonly from?: string; readonly once?: true };

const laterOf = (left: string | undefined, right: string | undefined): string | undefined => {
  if (left === undefined || right === undefined) return left ?? right;
  return left > right ? left : right;
};

// Whether a day has to be made again: it waits for a file or a picture, or the disk refused its note.
const isOpen = (record: ChatRecord, day: string): boolean => record.days[day]?.hash === '' || record.owed?.includes(day) === true;

// The day a chat is read from when it has something new: the first day that has to be made again, or
// the last day filed when that is earlier. The read starts a day earlier, since a day of the knowledge base
// can open up to a day before the same day in UTC, which is what the source counts in.
const openDay = (record: ChatRecord): string | undefined => {
  const last = Object.keys(record.days).toSorted(compareText).at(-1);
  const days = [...Object.keys(record.days), ...(record.owed ?? [])].toSorted(compareText);
  return days.find((day) => day === last || isOpen(record, day));
};

const readFrom = (record: ChatRecord, since: string | undefined): string | undefined => {
  const open = openDay(record);
  return laterOf(open === undefined ? undefined : dayBefore(open), since);
};

// Runs in a row that were refused before a chat is asked for with one call only.
const PATIENT_RUNS = 2;

// A read that Teams refused says nothing of the chat, so it is no try: the chat is asked for on each
// run, however long it takes. The entry keeps the reason, how many runs in a row were refused, and the
// tries of a file or a picture that the same last message still waits for.
export const refusedRead = (known: Attempt | undefined, version: string, name: string, reason: string): Attempt => ({
  attempts: known?.version === version ? triesLeft(known) : 1,
  version,
  name,
  reason,
  ...(wasRefused(known) ? { refused: (known.refused ?? 1) + 1 } : {}),
});

type Reach = { readonly read: boolean; readonly from?: string };

const SKIP: Reach = { read: false };

const from = (day: string | undefined): Reach => (day === undefined ? { read: true } : { read: true, from: day });

// A chat out of tries on its last message, for a file or a picture, waits for a new one or for
// the next day. One whose messages could not be read is asked for on each run. A chat never filed is read from the
// kept day, unless it holds nothing or went quiet before that day. A chat filed under a later day than
// the run now reaches is read again from the new day. Any other is read when its last message moved,
// or when a run before left it unfinished, from the last day it filed.
const reachOf = (state: ChatsState, chat: Chat, since: string | undefined, today: string | undefined): Reach => {
  const record = state.chats[chat.id];
  const attempt = state.retry?.[chat.id];
  if (isLeftAlone(attempt, chat.lastMessageAt, today)) return SKIP;
  if (record === undefined) return chat.lastMessageAt === '' || isBefore(chat.lastMessageAt, since) ? SKIP : from(since);
  if (widens(record.since, since)) return from(since);
  if (record.lastMessageAt === chat.lastMessageAt && attempt === undefined) return SKIP;
  return from(readFrom(record, since));
};

// The chats this run reads, each with its folder. The folders are given here, one after the other and
// before any chat is read, so two new chats of one name never take one folder between them.
export const chatWork = (state: ChatsState, chats: ReadonlyArray<Chat>, since: string | undefined, today?: string): ReadonlyArray<ChatRead> => {
  const taken = Object.values(state.chats).map((record) => record.folder);
  const reads: ChatRead[] = [];
  for (const chat of chats.filter((one) => isFollowed(state, one))) {
    const reach = reachOf(state, chat, since, today);
    if (!reach.read) continue;
    const folder = state.chats[chat.id]?.folder ?? chatFolderName(chat, taken);
    taken.push(folder);
    const once = (state.retry?.[chat.id]?.refused ?? 0) >= PATIENT_RUNS;
    reads.push({ chat, folder, ...(reach.from === undefined ? {} : { from: reach.from }), ...(once ? { once } : {}) });
  }
  return reads;
};

// What the note of a day was made from. A message edited, added or deleted changes it. Who wrote a
// message is left out: the hash stays what it was before ask-marcel-office-sync kept it, so no day is made again for it.
export const dayHash = (messages: ReadonlyArray<ChatMessage>): string => idHash(JSON.stringify(messages, (key: string, value: unknown) => (key === 'mine' ? undefined : value)));

// What one message shows in the note: a different mark is an edit.
export const messageMark = (message: ChatMessage): string => contentMark({ text: message.text, files: message.files, pictures: message.pictures });

// The mark of each message of a day, by its id.
export const dayIds = (messages: ReadonlyArray<ChatMessage>): Readonly<Record<string, string>> => Object.fromEntries(messages.map((message) => [message.id, messageMark(message)]));

// What a read comes to for a chat: the days to write, and the days filed that it no longer holds.
export type DayWork = { readonly write: ReadonlyArray<DayMessages>; readonly gone: ReadonlyArray<string> };

// A read that starts on a day holds only a part of that day where the knowledge base counts its days,
// and is whole from the day after. A day filed is made again, or taken for gone, only from a read that
// holds all of it; a day never filed is written from what the read holds, which is where the reach of
// the run begins. A day never filed that a prune deleted (`mark`, its limit day) is not written again:
// a day of a chat is never live, so the next prune would delete it again.
const isWhole = (day: string, readFromDay: string | undefined): boolean => readFromDay === undefined || readFromDay < day;

export const dayWork = (record: ChatRecord | undefined, readFromDay: string | undefined, days: ReadonlyArray<DayMessages>, mark?: string): DayWork => {
  const filed = record?.days ?? {};
  const write = days.filter(
    ({ day, messages }) =>
      (filed[day] === undefined && !prunedAway(mark, day, false)) || (filed[day] !== undefined && isWhole(day, readFromDay) && filed[day].hash !== dayHash(messages))
  );
  const read = new Set(days.map(({ day }) => day));
  const gone = Object.keys(filed).filter((day) => isWhole(day, readFromDay) && !read.has(day));
  return { write, gone };
};

// The day to read a chat from again, when the read holds a message that the note of a day it holds only
// a part of does not: Teams handed it over late, with its own, earlier time. That is the first day of the
// read, and west of UTC also the day before it. The read then starts one day before the late day. A day
// filed before ask-marcel-office-sync kept the ids of its messages cannot say what it holds, and is read
// again. The last day filed and a day that has to be made again are read again too when the kept day cut
// them: the read that starts on the kept day never holds such a day whole, so a new message, the
// picture or a deletion would never reach its note.
const holdsLate = (filed: DayRecord, part: DayMessages): boolean => {
  const known = filed.ids;
  return known === undefined || part.messages.some((message) => known[message.id] === undefined);
};

const daysCut = (record: ChatRecord | undefined, from: string | undefined): ReadonlyArray<string> => {
  if (record === undefined) return [];
  const days = Object.keys(record.days).toSorted(compareText);
  const open = days.filter((day, at) => isOpen(record, day) || at === days.length - 1);
  return open.filter((day) => !isWhole(day, from)).flatMap((day) => dayBefore(day) ?? []);
};

// The local day on which the kept day opens can be the day before it, west of UTC, and holding that one
// whole takes one day more. A day further back is out of reach.
const inReachOf = (day: string, since: string | undefined): boolean => since === undefined || day >= (dayBefore(dayBefore(since) ?? '') ?? since);

export const lateFrom = (record: ChatRecord | undefined, from: string | undefined, days: ReadonlyArray<DayMessages>, since: string | undefined): string | undefined => {
  const late = days.flatMap((part) => {
    const filed = record?.days[part.day];
    return filed !== undefined && !isWhole(part.day, from) && holdsLate(filed, part) ? (dayBefore(part.day) ?? []) : [];
  });
  return [...late, ...daysCut(record, from)].filter((day) => inReachOf(day, since)).toSorted(compareText)[0];
};

// The messages that belong in the notes: a read that starts before the kept day, to hold a day whole, also
// brings what was said before it. Of that, only what a note holds already stays, so a note never loses the
// hours that an earlier kept day gave it.
export const withinKept = (record: ChatRecord | undefined, days: ReadonlyArray<DayMessages>, since: string | undefined): ReadonlyArray<DayMessages> =>
  days.flatMap(({ day, messages }) => {
    const filed = record?.days[day];
    const holds = (message: ChatMessage): boolean => filed !== undefined && (filed.ids === undefined || filed.ids[message.id] !== undefined);
    const kept = messages.filter((message) => !isBefore(message.sent, since) || holds(message));
    return kept.length === 0 ? [] : [{ day, messages: kept }];
  });

// The record of a chat as this run found it: the name follows the chat, the folder stays.
export const chatRecord = (read: ChatRead, before: ChatRecord | undefined, since: string | undefined, cuts: ReadonlyArray<ZoneCut> = []): ChatRecord => ({
  name: chatName(read.chat),
  folder: read.folder,
  kind: read.chat.kind,
  lastMessageAt: read.chat.lastMessageAt,
  ...(since === undefined ? {} : { since }),
  ...(cuts.length === 0 ? {} : { cuts }),
  days: before?.days ?? {},
});

export const withDay = (record: ChatRecord, day: string, filed: DayRecord): ChatRecord => ({ ...record, days: { ...record.days, [day]: filed } });

// A read that ends goes back to each day that was owed and that is in reach, so only the days it was
// refused itself are owed after it.
export const withOwed = (record: ChatRecord, owed: ReadonlyArray<string>): ChatRecord => (owed.length === 0 ? record : { ...record, owed });

export const withoutDay = (record: ChatRecord, day: string): ChatRecord => ({ ...record, days: Object.fromEntries(Object.entries(record.days).filter(([held]) => held !== day)) });

export const withChat = (state: ChatsState, chatId: string, record: ChatRecord): ChatsState => ({ ...state, chats: { ...state.chats, [chatId]: record } });
