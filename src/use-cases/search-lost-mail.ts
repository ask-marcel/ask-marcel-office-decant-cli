import { conversationsFound, searchStopped, withPage } from '../domain/lost-mail.ts';
import type { FoundMail, LostMailSearch, SearchedFolder } from '../domain/lost-mail.ts';
import { MAILBOX_NAME, threadOfConversation } from '../domain/mail-state.ts';
import type { MailboxState } from '../domain/mail-state.ts';
import type { MailFolder } from '../domain/mail-folder.ts';
import type { MailDeltaPage } from '../domain/mail-message.ts';
import type { ReportEntry } from '../domain/report.ts';
import { prunedAway } from '../domain/prune-mark.ts';
import type { Result } from '../domain/result.ts';
import { joinedUnresolved } from '../domain/unresolved-mail.ts';
import { ok } from '../domain/result.ts';
import { isBefore } from '../domain/sync-window.ts';
import { FILTERED_CEILING } from './filtered-ceiling.ts';
import { expiredCursor, notFound } from './graph-status.ts';
import type { Logger } from './ports/logger.ts';
import type { MailReader, MailReaderError } from './ports/mail-reader.ts';
import type { Progress } from './ports/progress.ts';
import type { StepError } from './ports/step-error.ts';

export type SearchDeps = { readonly reader: MailReader; readonly logger: Logger; readonly progress: Progress };

export type SearchInput = {
  readonly folders: ReadonlyArray<MailFolder>;
  // The folders among them that no list of this run named, for one was refused, and whether one was: a folder
  // that nobody knows can be there then. Absent, every list came.
  readonly unlisted?: ReadonlySet<string>;
  readonly listed?: boolean;
  readonly since: string | undefined;
  readonly save: (state: MailboxState) => Promise<Result<void, StepError>>;
};

// `found` is the conversations the search asks for, given by the run that read all it could, and `whole`
// says that it read each folder of the mailbox to its end. `refused` names each folder it stopped in.
export type Searched = {
  readonly state: MailboxState;
  readonly found?: ReadonlyArray<string>;
  readonly whole?: boolean;
  readonly refused: ReadonlyArray<ReportEntry>;
};

const SEARCHING = `${MAILBOX_NAME}, looking one time for mail that is missing`;

// How many pages of 100 messages the search reads between two saves: a run stopped part way reads these again.
const PAGES_A_SAVE = 50;

// A message no thread holds, in the reach of the run. One a prune let go is not lost.
const isLostIn = (state: MailboxState, since: string | undefined, message: FoundMail): boolean =>
  threadOfConversation(state, message.conversationId) === undefined && !isBefore(message.received, since) && !prunedAway(state.prunedBefore, message.received, message.live);

const fromTheStart = (id: string, since: string | undefined): SearchedFolder => (since === undefined ? { id } : { id, read: 0 });

const pageOf = async (deps: SearchDeps, at: SearchedFolder, since: string | undefined): Promise<Result<MailDeltaPage, MailReaderError>> => {
  if (at.next !== undefined) return deps.reader.deltaFrom(at.next);
  return deps.reader.folderDelta(at.id, at.read === undefined ? undefined : since);
};

// Where the search stands in a folder after a page: the next page, the whole folder when a read from a day
// returned too much to trust, or nothing when the folder is at its end.
const after = (at: SearchedFolder, page: MailDeltaPage, seen: Set<string>): SearchedFolder | undefined => {
  const read = at.read === undefined ? undefined : at.read + page.messages.length;
  if (read !== undefined && read >= FILTERED_CEILING) return { id: at.id };
  if (page.nextLink === undefined || seen.has(page.nextLink)) return undefined;
  seen.add(page.nextLink);
  return { id: at.id, next: page.nextLink, ...(read === undefined ? {} : { read }) };
};

const NONE_UNLISTED: ReadonlySet<string> = new Set();

type Asking = {
  readonly unlisted: ReadonlySet<string>;
  readonly since: string | undefined;
  readonly isLost: (message: FoundMail) => boolean;
  readonly keep: (search: LostMailSearch) => Promise<Result<void, StepError>>;
};

type FolderSearch = { readonly search: LostMailSearch; readonly refused?: MailReaderError };

const others = (search: LostMailSearch, id: string): ReadonlyArray<SearchedFolder> => search.at.filter((folder) => folder.id !== id);

// Where the read of one folder stands: `at` is absent at its end.
type FolderRead = { readonly at?: SearchedFolder; readonly found: ReadonlyArray<FoundMail>; readonly seen: Set<string>; readonly restarted: boolean };

// One page further. When Outlook no longer takes the link of a page, the folder is read again from its
// start, one time in a run. The links seen before say nothing of this second read: it can give the same ones.
const pageFurther = async (deps: SearchDeps, at: SearchedFolder, read: FolderRead, asking: Asking): Promise<Result<FolderRead, MailReaderError>> => {
  const page = await pageOf(deps, at, asking.since);
  if (page.ok) return ok({ ...read, at: after(at, page.value, read.seen), found: withPage(read.found, page.value.messages, asking.isLost) });
  if (read.restarted || at.next === undefined || !expiredCursor(page.error)) return page;
  return ok({ ...read, at: fromTheStart(at.id, asking.since), seen: new Set(), restarted: true });
};

// One folder, read to its end from where the search stands.
const searchFolder = async (deps: SearchDeps, folder: MailFolder, from: LostMailSearch, asking: Asking): Promise<Result<FolderSearch, StepError>> => {
  const rest = others(from, folder.id);
  const start = from.at.find(({ id }) => id === folder.id) ?? fromTheStart(folder.id, asking.since);
  let read: FolderRead = { at: start, found: from.found, seen: new Set(), restarted: false };
  let pages = 0;
  while (read.at !== undefined) {
    const search = { ...from, at: [...rest, read.at], found: read.found };
    const kept = pages > 0 && pages % PAGES_A_SAVE === 0 ? await asking.keep(search) : ok(undefined);
    if (!kept.ok) return kept;
    const further = await pageFurther(deps, read.at, read, asking);
    // A folder that no list named, and that is gone, was deleted since: nothing is left to read of it.
    if (!further.ok && asking.unlisted.has(folder.id) && notFound(further.error)) return ok({ search: { ...search, done: [...from.done, folder.id], at: rest } });
    if (!further.ok) return ok({ search, refused: further.error });
    read = further.value;
    pages += 1;
    deps.progress.detail(folder.name, `${String(pages)} pages read`);
  }
  return ok({ search: { ...from, done: [...from.done, folder.id], at: rest, found: read.found } });
};

// The folders left to read, last the ones the search stopped in: one that Microsoft always refuses would
// hold the others.
const owedFolders = (state: MailboxState, search: LostMailSearch, folders: ReadonlyArray<MailFolder>): ReadonlyArray<MailFolder> => {
  const owed = folders.filter((folder) => state.folders[folder.id]?.deltaLink !== undefined && !search.done.includes(folder.id));
  const stopped = new Set(search.at.map(({ id }) => id));
  return [...owed.filter((folder) => !stopped.has(folder.id)), ...owed.filter((folder) => stopped.has(folder.id))];
};

type FoldersSearch = { readonly search: LostMailSearch; readonly refused: ReadonlyArray<ReportEntry>; readonly cut: boolean };

// A folder that is refused costs only itself. When Microsoft is busy, the next folder would wait as long
// for the same answer, so the search is `cut` there and the next run goes on.
const searchFolders = async (deps: SearchDeps, owed: ReadonlyArray<MailFolder>, from: LostMailSearch, asking: Asking): Promise<Result<FoldersSearch, StepError>> => {
  const refused: ReportEntry[] = [];
  let search = from;
  for (const folder of owed) {
    deps.progress.begin(folder.name);
    const read = await searchFolder(deps, folder, search, asking);
    if (!read.ok) return read;
    deps.progress.step(folder.name);
    search = read.value.search;
    const error = read.value.refused;
    if (error === undefined) continue;
    refused.push(searchStopped(folder.name, error.message));
    if (error.kind !== 'permanent') return ok({ search, refused, cut: true });
  }
  return ok({ search, refused, cut: false });
};

// What was found is asked for once no folder is left but the refused ones, like a conversation whose
// headers were refused. One that is kept already has the messages of both: the kept ones can be gone by the
// time it is asked for. A search that read no folder to its end knows nothing yet, so it says nothing.
const handedOn = (state: MailboxState, { folders, listed }: SearchInput, { search, refused, cut }: FoldersSearch): Searched => {
  if (cut) return { state: { ...state, lostMail: search }, refused };
  const missing = Object.entries(conversationsFound(search.found)).filter(([id]) => threadOfConversation(state, id) === undefined);
  const silent = search.done.length === 0 || (missing.length === 0 && search.told === true);
  const told = silent ? search.told : true;
  const left: Pick<MailboxState, 'lostMail' | 'lostMailSearched'> =
    refused.length === 0 ? { lostMail: undefined, lostMailSearched: true } : { lostMail: { ...search, found: [], ...(told === undefined ? {} : { told }) } };
  const joined = missing.map(([id, entry]) => {
    const kept = state.unresolved?.[id];
    return [id, kept === undefined ? entry : joinedUnresolved(entry, kept)] as const;
  });
  const whole = listed !== false && folders.every((folder) => search.done.includes(folder.id));
  return {
    state: { ...state, ...left, unresolved: { ...state.unresolved, ...Object.fromEntries(joined) } },
    ...(silent ? {} : { found: missing.map(([id]) => id), whole }),
    refused,
  };
};

// Version 0.3.0 could lose a new conversation without a word, and kept nothing that says which one. So a
// state that is owed this search has each folder read whole one time, beside its cursor, which stays as it
// is: only the cursor names what was removed since the last run. A folder with no cursor is read whole by
// the run itself. A refusal does not stop the run, and the next one goes on from there.
export const searchLostMail = async (deps: SearchDeps, input: SearchInput, state: MailboxState): Promise<Result<Searched, StepError>> => {
  const { lostMail } = state;
  if (lostMail === undefined) return ok({ state: state.lostMailSearched === true ? state : { ...state, lostMailSearched: true }, refused: [] });
  const owed = owedFolders(state, lostMail, input.folders);
  deps.progress.start(owed.length, SEARCHING);
  const keep = async (now: LostMailSearch): Promise<Result<void, StepError>> => input.save({ ...state, lostMail: now });
  const read = await searchFolders(deps, owed, lostMail, {
    unlisted: input.unlisted ?? NONE_UNLISTED,
    since: input.since,
    isLost: (message) => isLostIn(state, input.since, message),
    keep,
  });
  deps.progress.done();
  if (!read.ok) return read;
  const searched = handedOn(state, input, read.value);
  deps.logger.info('mail.searched', { owed: owed.length, refused: searched.refused.length, messages: read.value.search.found.length });
  const saved = await input.save(searched.state);
  return saved.ok ? ok(searched) : saved;
};
