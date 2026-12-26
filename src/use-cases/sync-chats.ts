import { peekAt } from './peek-at.ts';
import type { LinkAddress } from '../domain/refused-link.ts';
import { chatMembers, chatName } from '../domain/chat.ts';
import { PICTURES_BROUGHT } from '../domain/brought-pictures.ts';
import { NOTHING_TO_MEND } from '../domain/mended-notes.ts';
import type { Chat } from '../domain/chat.ts';
import { byDay } from '../domain/chat-document.ts';
import type { DayMessages } from '../domain/chat-document.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import type { Change } from '../domain/change-row.ts';
import { dayRemoved, dayWritten } from '../domain/chat-changes.ts';
import type { DayOf } from '../domain/chat-changes.ts';
import { sameWrite } from '../domain/steady-write.ts';
import { chatIndexPage, chatsIndexPage } from '../domain/chat-index.ts';
import {
  CHATS_FOLDER,
  CHATS_SOURCE,
  CHAT_UNREAD,
  chatRecord,
  chatWork,
  dayWork,
  emptyChatsState,
  following,
  lateFrom,
  withinKept,
  missesFollowed,
  parseChatsState,
  refusedRead,
  serializeChatsState,
  unknownChatZones,
  withChat,
  withDay,
  withListCut,
  withOwed,
  withoutDay,
} from '../domain/chat-state.ts';
import type { ChatRead, ChatRecord, ChatsState, DayRecord, Follow } from '../domain/chat-state.ts';
import { INDEX_FILE } from '../domain/index-page.ts';
import { sameIgnoringCase } from '../domain/kb-path.ts';
import type { ReportEntry } from '../domain/report.ts';
import { NO_ACCESS_REASON, withGaveUp } from '../domain/report.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { clearAttempt, gaveUpNotes, givenUpNotes, isGivenUp, lastAsked, nextAttempt, recordAttempt } from '../domain/retry-ledger.ts';
import { dayOfRun, isBusy, isBusyKind, lastTriesLast } from '../domain/retry-policy.ts';
import { tried } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import { partsOf, reachingBack } from '../domain/prune-mark.ts';
import { cutsFor } from '../domain/zone-cuts.ts';
import type { ZoneCut } from '../domain/zone-cuts.ts';
import { writeDay } from './chat-day.ts';
import type { ChatDayDeps, DayPlace } from './chat-day.ts';
import { inPool } from './in-pool.ts';
import type { ChatReader, ChatReaderError } from './ports/chat-reader.ts';
import { saveStateWith } from './paced-states.ts';
import type { SaveState } from './paced-states.ts';
import type { Progress } from './ports/progress.ts';
import { recordAll } from './record-rows.ts';
import type { RunFiles } from './record-rows.ts';
import { refusedStep } from './refused-step.ts';
import type { StepError } from './ports/step-error.ts';
import { readState } from './state-file.ts';
import { letGo, setAside } from './put-aside.ts';
import { refusedAccess } from './thread-links.ts';
import type { RunNotes, RunSummary, SourceRun } from './sync-site.ts';
import { writeReport } from './sync-site.ts';
import { askRefusedLinks } from './refused-links.ts';
import type { LinkingNote, RefusedLinks, RefusedLinksDeps } from './refused-links.ts';

export const CHATS_STATE_FILE = '.sync-state.json';

export type SyncChatsDeps = Omit<ChatDayDeps, 'reader' | 'progress'> & {
  // How the state is saved after each chat. Absent, it is written each time.
  readonly saveState?: SaveState;
  readonly reader: ChatReader;
  readonly progress: Progress;
  // How the one try a day of an item out of tries is made. Absent, it is made like any other.
  readonly lastTries?: LastTries;
  // What asks again for the linked files that the source refused. Absent, none is.
  readonly refusedLinks?: RefusedLinksDeps;
};

// The chats are one source: every chat, or the ones named run after run, each read from the last day
// it filed. Only messages written on or after `since` are filed; absent, every message is.
export type SyncChatsInput = RunFiles & {
  readonly dryRun: boolean;
  readonly concurrency: number;
  readonly maxBytes: number;
  readonly since?: string;
  // Follow every chat from this run on.
  readonly all?: boolean;
  // Follow one more chat, named by its topic, by somebody in it, or by its id.
  readonly chat?: string;
};

export type SyncChats = (input: SyncChatsInput) => Promise<Result<SourceRun, StepError>>;

const EMPTY: RunSummary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

const NO_NOTES: RunNotes = { skipped: [], failed: [], givenUp: [], archived: [] };

const failed = (step: string, cause: string, message: string): Result<never, StepError> => ({ ok: false, error: { step, cause, message } });

export const chatsRoot = (kbRoot: string): string => `${kbRoot}/${CHATS_FOLDER}`;

// A state of another version is left where it is and started over in memory, never written back over until a chat
// lands: the notes on disk are the valuable half.
const loadState = async (deps: SyncChatsDeps): Promise<Result<ChatsState, StepError>> => {
  const held = await readState(deps.files, `${chatsRoot(deps.kbRoot)}/${CHATS_STATE_FILE}`, parseChatsState, ({ message }) =>
    deps.logger.warn('chats-state.unreadable', { cause: message })
  );
  return held.ok ? ok(held.value ?? { ...emptyChatsState(), ...PICTURES_BROUGHT, ...NOTHING_TO_MEND }) : held;
};

const holds = (text: string, asked: string): boolean => text.toLowerCase().includes(asked.toLowerCase());

// How many names a refusal lists before it stops.
const NAMED_IN_REFUSAL = 10;

// The status that a list cut short is given, as for the list of sites.
const TOO_LARGE = 413;

const LIST_CUT = 'Teams said that there are more chats, and gave no way to ask for them';

// The chat can still be there, so this is not a name that nobody has: a later run may ask for it again.
const notInCutList = (asked: string): Result<never, StepError> =>
  err({ step: 'findChat', cause: 'list-cut', status: TOO_LARGE, message: `no chat in the list that Teams gave is named ${asked}. ${LIST_CUT}` });

// A chat is named by its id, by its whole name, or by a part of its name or of somebody in it. A name
// that fits more than one chat is refused with the chats it fits, so the run never files a chat
// nobody meant. In a list that was cut short, a part of a name can fit a chat that is not there too.
const chatNamed = (chats: ReadonlyArray<Chat>, asked: string, cut: boolean): Result<Chat, StepError> => {
  const exact = chats.filter((chat) => chat.id === asked || sameIgnoringCase(chatName(chat), asked));
  const found = exact.length > 0 ? exact : chats.filter((chat) => holds(chatName(chat), asked) || chat.members.some((member) => holds(member, asked)));
  const [only, ...others] = found;
  const refused = (message: string): Result<never, StepError> => failed('findChat', 'bad-choice', cut ? `${message}. ${LIST_CUT}, so another chat can have this name` : message);
  if (only === undefined) return cut ? notInCutList(asked) : refused(`no chat of yours is named ${asked}`);
  if (others.length === 0) return cut && exact.length === 0 ? refused(`${asked} is a part of one name, give the whole name or the id: ${chatName(only)}`) : ok(only);
  const names = found.slice(0, NAMED_IN_REFUSAL).map(chatName).join('; ');
  return refused(`${asked} names ${found.length} chats, give more of the name or the id: ${names}`);
};

const askedOf = (input: SyncChatsInput, chats: ReadonlyArray<Chat>, cut: boolean): Result<Follow | undefined, StepError> => {
  if (input.all === true) return ok('all');
  if (input.chat === undefined) return ok(undefined);
  const named = chatNamed(chats, input.chat, cut);
  return named.ok ? ok([named.value.id]) : named;
};

// What reading one chat came to. No record means its messages could not be read, and the chat is as
// it was.
type ChatDone = {
  readonly record?: ChatRecord;
  readonly written: number;
  readonly failed: ReadonlyArray<ReportEntry>;
  readonly skipped: ReadonlyArray<ReportEntry>;
  readonly archived: ReadonlyArray<ReportEntry>;
  readonly changes: ReadonlyArray<Change>;
  // Microsoft was busy or did not answer.
  readonly busy?: boolean;
  // What each day written now says of the files it links to.
  readonly refused: ReadonlyArray<{ readonly where: string; readonly links: ReadonlyArray<LinkAddress> }>;
};

const placeOf = (deps: SyncChatsDeps, input: SyncChatsInput, read: ChatRead): DayPlace => ({
  chatId: read.chat.id,
  name: chatName(read.chat),
  kind: read.chat.kind,
  members: chatMembers(read.chat),
  root: `${chatsRoot(deps.kbRoot)}/${read.folder}`,
  maxBytes: input.maxBytes,
});

// A day the chat no longer holds goes under the archive with what it kept beside its note, and gives
// its row.
const archiveDay = async (deps: SyncChatsDeps, place: DayPlace, day: string, filed: DayRecord): Promise<{ readonly entry: ReportEntry; readonly change: Change }> => {
  const aside = await setAside(deps, [filed.file, ...(filed.held ?? [])]);
  await letGo(deps, aside);
  for (const missed of aside.failed) deps.logger.warn('archive.failed', { path: missed.path, cause: missed.error.kind });
  const archived = aside.moved.find((move) => move.from === filed.file)?.to;
  return {
    entry: { path: `${place.name}/${day}`, reason: 'no message left at the source' },
    change: dayRemoved({ chatId: place.chatId, day, kbRoot: deps.kbRoot }, filed, archived),
  };
};

const NOTHING_DONE: ChatDone = { written: 0, failed: [], skipped: [], archived: [], changes: [], refused: [] };

// A chat whose messages Teams will not give is left as it was. Refused with 403, it is one the person
// has no access to: left in place, and asked once more by the next run, at the cost of one call.
// Any other cause is a failure, tried again by the next run.
const unreadChat = (deps: SyncChatsDeps, place: DayPlace, error: ChatReaderError): ChatDone => {
  if (refusedAccess(error)) return { ...NOTHING_DONE, skipped: [{ path: place.name, reason: NO_ACCESS_REASON, place: place.name, chatId: place.chatId }] };
  deps.logger.warn('chat.unread', { chat: place.chatId, cause: error.kind });
  return { ...NOTHING_DONE, failed: [{ path: place.name, reason: `${CHAT_UNREAD}${error.message}`, chatId: place.chatId }], busy: isBusyKind(error.kind) };
};

// The messages of a chat by day, where the notes that the chat has already leave off.
const daysOf = (
  deps: SyncChatsDeps,
  state: ChatsState,
  before: ChatRecord | undefined,
  messages: ReadonlyArray<ChatMessage>
): { readonly cuts: ReadonlyArray<ZoneCut>; readonly days: ReadonlyArray<DayMessages> } => {
  const first = state.zone ?? deps.timezone;
  const cuts = cutsFor(before?.cuts ?? [], first, deps.timezone, Object.keys(before?.days ?? {}));
  return { cuts, days: byDay(messages, first, cuts) };
};

type DaysRead = ReturnType<typeof daysOf> & { readonly from: string | undefined };

// What the chat holds from its day on, by day. A message that came late to the first day, of which the
// read holds only a part, has the chat read once more from the day before, which holds that day whole. So
// has a first day that the kept day cut.
const readDays = async (deps: SyncChatsDeps, input: SyncChatsInput, state: ChatsState, read: ChatRead): Promise<Result<DaysRead, ChatReaderError>> => {
  const before = state.chats[read.chat.id];
  const messages = await deps.reader.messages(read.chat.id, read.from, read.once);
  if (!messages.ok) return messages;
  const days = daysOf(deps, state, before, messages.value);
  const earlier = lateFrom(before, read.from, days.days, input.since);
  if (earlier === undefined) return ok({ ...days, from: read.from });
  const again = await deps.reader.messages(read.chat.id, earlier, read.once);
  if (!again.ok) return again;
  const whole = daysOf(deps, state, before, again.value);
  return ok({ ...whole, days: withinKept(before, whole.days, input.since), from: earlier });
};

const readChat = async (deps: SyncChatsDeps, input: SyncChatsInput, state: ChatsState, read: ChatRead): Promise<ChatDone> => {
  const place = placeOf(deps, input, read);
  deps.progress.begin(place.name);
  const before = state.chats[read.chat.id];
  const held = await readDays(deps, input, state, read);
  if (!held.ok) return unreadChat(deps, place, held.error);
  const { cuts, days } = held.value;
  const work = dayWork(before, held.value.from, days, state.prunedBefore);
  let record = chatRecord(read, before, input.since, cuts);
  const done: { written: number; failed: ReportEntry[]; skipped: ReportEntry[]; archived: ReportEntry[]; changes: Change[]; refused: ChatDone['refused'][number][] } = {
    written: 0,
    failed: [],
    skipped: [],
    archived: [],
    changes: [],
    refused: [],
  };
  const owed: string[] = [];
  for (const day of work.write) {
    const filed = await writeDay(deps, place, day, before?.days[day.day]);
    done.failed.push(...filed.failed);
    done.skipped.push(...filed.skipped);
    if (filed.record === undefined) {
      owed.push(day.day);
      continue;
    }
    const of: DayOf = { chatId: read.chat.id, day: day.day, kbRoot: deps.kbRoot };
    const change = dayWritten({ of, before: before?.days[day.day], after: filed.record, messages: day.messages, archived: filed.archived });
    if (change !== undefined) done.changes.push(change);
    record = withDay(record, day.day, filed.record);
    done.refused.push({ where: dayPlace(read.chat.id, day.day), links: filed.refusedLinks ?? [] });
    if (filed.unchanged !== true) done.written += 1;
  }
  for (const [day, filed] of Object.entries(record.days).filter(([held]) => work.gone.includes(held))) {
    const gone = await archiveDay(deps, place, day, filed);
    done.archived.push(gone.entry);
    done.changes.push(gone.change);
    record = withoutDay(record, day);
  }
  return { record: withOwed(record, owed), ...done, busy: done.failed.some((entry) => isBusy(entry.reason)) };
};

// A chat out of tries, for a file or a picture, has its one try a day, which the run can leave for the
// next one.
const readOrLeave = async (deps: SyncChatsDeps, input: SyncChatsInput, state: ChatsState, read: ChatRead): Promise<ChatDone | undefined> =>
  tried(
    deps.lastTries,
    isGivenUp(state.retry?.[read.chat.id], read.chat.lastMessageAt),
    async () => readChat(deps, input, state, read),
    (done) => done.busy === true
  );

// The chats this run gave up on, each with its id: the ledger holds one entry for each chat.
const gaveUpChats = (before: ChatsState['retry'], after: ChatsState['retry']): ReadonlyArray<ReportEntry> =>
  Object.entries(after ?? {}).flatMap(([chatId, attempt]) => gaveUpNotes(before, { [chatId]: attempt }).map((note) => ({ ...note, chatId })));

type Progressing = { readonly summary: RunSummary; readonly notes: RunNotes; readonly state: ChatsState };

// A chat with a file or a picture that did not arrive is tried again on the next run, three runs in all
// on the same last message, and once a day after that. Out of tries, it is named under its own heading, not as a failure to try
// again, by the first day that waits: that is the note or the picture to look for. A chat whose messages
// could not be read is a failure in each run. One refused as no access
// leaves the ledger as it is: what it still waits for comes when the access does.
const withTries = (deps: SyncChatsDeps, state: ChatsState, read: ChatRead, done: ChatDone): { readonly state: ChatsState; readonly failed: ReadonlyArray<ReportEntry> } => {
  const version = read.chat.lastMessageAt;
  const [first] = done.failed;
  if (first === undefined && done.record === undefined) return { state, failed: [] };
  if (first === undefined) return { state: { ...state, retry: clearAttempt(state.retry, read.chat.id) }, failed: [] };
  const known = state.retry?.[read.chat.id];
  const attempt =
    done.record === undefined ? refusedRead(known, version, first.path, first.reason) : nextAttempt(known, version, first.path, first.reason, dayOfRun(deps.clock.nowIso()));
  return { state: { ...state, retry: recordAttempt(state.retry, read.chat.id, attempt) }, failed: isGivenUp(attempt, version) ? [] : done.failed };
};

const fold = (deps: SyncChatsDeps, carried: Progressing, read: ChatRead, done: ChatDone): Progressing => {
  const filed = done.record === undefined ? carried.state : withChat(carried.state, read.chat.id, done.record);
  const tried = withTries(deps, filed, read, done);
  return {
    state: tried.state,
    summary: {
      ...carried.summary,
      converted: carried.summary.converted + done.written,
      archived: carried.summary.archived + done.archived.length,
      skipped: carried.summary.skipped + done.skipped.length,
      failed: carried.summary.failed + (done.failed.length > 0 ? 1 : 0),
    },
    notes: {
      ...carried.notes,
      failed: [...carried.notes.failed, ...tried.failed],
      skipped: [...carried.notes.skipped, ...done.skipped],
      archived: [...carried.notes.archived, ...done.archived],
    },
  };
};

// A day of a chat, as the list of the refused files names it.
const dayPlace = (chatId: string, day: string): string => `${chatId}/${day}`;

const linkingDays = (state: ChatsState): ReadonlyArray<LinkingNote> =>
  Object.entries(state.chats).flatMap(([chatId, record]) =>
    Object.entries(record.days).map(([day, filed]) => ({ where: dayPlace(chatId, day), files: filed.held ?? [], links: filed.links ?? {}, versions: filed.versions ?? {} }))
  );

// A day with a file that opens now is made again: the chat is read as one with a new message, from the
// first such day.
const withOpened = (state: ChatsState, opened: ReadonlyArray<string>): ChatsState => ({
  ...state,
  chats: Object.fromEntries(
    Object.entries(state.chats).map(([chatId, record]) => {
      const days = Object.entries(record.days).map(([day, filed]) => [day, opened.includes(dayPlace(chatId, day)) ? { ...filed, hash: '' } : filed] as const);
      const touched = days.some(([day, filed]) => filed !== record.days[day]);
      return [chatId, touched ? { ...record, lastMessageAt: '', days: Object.fromEntries(days) } : record];
    })
  ),
});

const save = async (deps: SyncChatsDeps, state: ChatsState): Promise<Result<undefined, StepError>> => {
  const path = `${chatsRoot(deps.kbRoot)}/${CHATS_STATE_FILE}`;
  const text = (): string => serializeChatsState({ ...state, lastRun: deps.clock.nowIso() });
  const written = await saveStateWith(deps, path, text);
  return written.ok ? ok(undefined) : failed('saveState', written.error.kind, written.error.message);
};

// A page that will not write is logged and leaves the run standing: the notes themselves landed.
const writePage = async (deps: SyncChatsDeps, path: string, page: string): Promise<void> => {
  const written = await deps.files.writeText(path, page);
  if (!written.ok) deps.logger.warn('index.failed', { path, cause: written.error.kind });
};

// The page of each chat that this run did not read. One that an earlier run could not write comes then, and one that is there
// already stays as it is.
const writeOtherPages = async (deps: SyncChatsDeps, state: ChatsState, reads: ReadonlyArray<ChatRead>): Promise<void> => {
  const isRead = new Set(reads.map(({ chat }) => chat.id));
  for (const [id, record] of Object.entries(state.chats)) {
    if (isRead.has(id)) continue;
    const [path, page] = [`${chatsRoot(deps.kbRoot)}/${record.folder}/${INDEX_FILE}`, chatIndexPage(record)];
    const there = await peekAt(deps.files, path);
    if (!there.ok || !sameWrite(there.value, page)) await writePage(deps, path, page);
  }
};

type Outcome = { readonly progressing: Progressing; readonly saved: Result<undefined, StepError> };

// Every place of the limit stays busy: a chat that ends hands its place to the next one. Each chat
// is folded into the state and saved as it ends, so a run that stops keeps what it filed.
const readChats = async (
  deps: SyncChatsDeps,
  input: SyncChatsInput,
  state: ChatsState,
  reads: ReadonlyArray<ChatRead>,
  refusedLinks: RefusedLinks,
  unlisted: ReadonlyArray<ReportEntry>
): Promise<Outcome> => {
  let progressing: Progressing = { summary: { ...EMPTY, failed: unlisted.length }, notes: { ...NO_NOTES, failed: unlisted }, state };
  let saved: Result<undefined, StepError> = ok(undefined);
  deps.progress.start(reads.length, CHATS_SOURCE.name);
  await inPool(
    reads,
    input.concurrency,
    (read) => readOrLeave(deps, input, state, read),
    async (read, done) => {
      if (done === undefined) {
        deps.progress.step(chatName(read.chat));
        return true;
      }
      // The rows first: a row on disk with no state is given again by the next run, a state with no row
      // never is.
      const next = fold(deps, progressing, read, done);
      const notes = withGaveUp(next.notes, gaveUpChats(state.retry, next.state.retry));
      const recorded = await recordAll(input, done.changes, { kind: 'chats', source: CHATS_SOURCE.name, notes });
      if (!recorded.ok) {
        saved = err(recorded.error);
        return false;
      }
      progressing = next;
      for (const { where, links } of done.refused) await refusedLinks.note(where, links);
      const record = progressing.state.chats[read.chat.id];
      if (record !== undefined) await writePage(deps, `${chatsRoot(deps.kbRoot)}/${record.folder}/${INDEX_FILE}`, chatIndexPage(record));
      saved = await save(deps, progressing.state);
      deps.progress.step(chatName(read.chat));
      return saved.ok;
    }
  );
  deps.progress.done();
  return { progressing, saved };
};

// A day given by hand before the one a chat was read under gets its old days again: the mark of the
// last prune goes, for all the chats.
const withinReach = (state: ChatsState, since: string | undefined): ChatsState => reachingBack(state, partsOf(state.chats), since);

// The chats stop before one is read or filed, and their state stays as it is: a run on a system that knows the
// zone goes on from there. A prune in the same update still deletes old notes.
const unknownZone = (zones: ReadonlyArray<string>): Result<never, StepError> =>
  failed(
    'chatsZone',
    'unknown-zone',
    `this computer does not know the time zone the chats were filed in (${zones.join(', ')}), so no chat was read or filed. Run ask-marcel-office-sync on a computer that knows it, or install a newer version`
  );

// Teams says that there are more chats and gives no way to ask for them. The chats it did list are filed.
const LIST_CUT_SHORT: ReportEntry = {
  path: CHATS_SOURCE.name,
  reason: `${LIST_CUT}. A chat that is not in its list was not read. Each run asks again, and this is not named again while it stays so`,
};

type Listed = { readonly chats: ReadonlyArray<Chat>; readonly cut: boolean };

const listChats = async (deps: SyncChatsDeps): Promise<Result<Listed, StepError>> => {
  const told: true[] = [];
  const chats = await deps.reader.listChats(() => told.push(true));
  return chats.ok ? ok({ chats: chats.value, cut: told.length > 0 }) : refusedStep('listChats', chats.error);
};

// A cut that can hide a followed chat is logged by each run, and named by the first one that sees it. It is
// named again by the run that begins to follow every chat, since more can be missing then.
const cutNotes = (deps: SyncChatsDeps, loaded: ChatsState, state: ChatsState, missed: boolean): ReadonlyArray<ReportEntry> => {
  if (!missed) return [];
  deps.logger.warn('chats.list-cut', {});
  const followsAllNow = state.follow === 'all' && loaded.follow !== 'all';
  return loaded.listCut === true && !followsAllNow ? [] : [LIST_CUT_SHORT];
};

export const createSyncChats =
  (run: SyncChatsDeps): SyncChats =>
  async (input) => {
    const held = await loadState(run);
    if (!held.ok) return held;
    const loaded = held.value;
    const deps: SyncChatsDeps = { ...run, lastRun: loaded.lastRun };
    const unknown = unknownChatZones(loaded);
    if (unknown.length > 0) return unknownZone(unknown);
    const listed = await listChats(deps);
    if (!listed.ok) return listed;
    const { chats, cut } = listed.value;
    const asked = askedOf(input, chats, cut);
    if (!asked.ok) return asked;
    const filed = { zone: deps.timezone, ...withinReach(following(loaded, asked.value), input.since) };
    const refusedLinks = await askRefusedLinks(input.dryRun ? undefined : deps.refusedLinks, chatsRoot(deps.kbRoot), linkingDays(filed));
    const state = withOpened(filed, refusedLinks.opened);
    const work = chatWork(state, chats, input.since, dayOfRun(deps.clock.nowIso()));
    const reads = lastTriesLast(work, ({ chat }) => lastAsked(state.retry?.[chat.id], chat.lastMessageAt));
    const missed = cut && missesFollowed(state, chats);
    if (input.dryRun) return ok({ ...CHATS_SOURCE, source: CHATS_SOURCE.name, summary: { ...EMPTY, queued: reads.length }, notes: NO_NOTES });
    const { progressing, saved } = await readChats(deps, input, state, reads, refusedLinks, cutNotes(deps, loaded, state, missed));
    if (!saved.ok) return saved;
    // Saved once at the end as well as per chat, so a run that found nothing to read still stamps its
    // own file and keeps what it was asked to follow. Only here does it keep that the cut was named, since
    // a run that is killed before names nothing.
    const stamped = await save(deps, withListCut(progressing.state, missed));
    if (!stamped.ok) return stamped;
    await writeOtherPages(deps, progressing.state, reads);
    await writePage(deps, `${chatsRoot(deps.kbRoot)}/${INDEX_FILE}`, chatsIndexPage(progressing.state, deps.timezone));
    const after = progressing.state.retry;
    const notes = withGaveUp({ ...progressing.notes, givenUp: givenUpNotes(after) }, gaveUpChats(loaded.retry, after));
    await writeReport(deps, input, chatsRoot(deps.kbRoot), CHATS_SOURCE.name, progressing.summary, notes);
    return ok({ id: CHATS_SOURCE.id, kind: 'chats', source: CHATS_SOURCE.name, summary: progressing.summary, notes });
  };
