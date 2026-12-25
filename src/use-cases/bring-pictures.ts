import { dirname } from 'node:path/posix';
import { chatsWithBrought, picturelessIn, threadsWithBrought } from '../domain/brought-pictures.ts';
import type { Brought, Pictureless, PicturesMark, PicturesToName } from '../domain/brought-pictures.ts';
import { parseChatsState, serializeChatsState, unknownChatZones } from '../domain/chat-state.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import { parseGroupState, serializeGroupState } from '../domain/group-state.ts';
import type { GroupState } from '../domain/group-state.ts';
import { SCANNED_PDF_NOTE, saidWhyUnread, saysNoTextLayer } from '../domain/kb-document.ts';
import { mailboxOwingFiles, owingFiles } from '../domain/lost-files.ts';
import type { LostFile } from '../domain/lost-files.ts';
import { filesOfThread, parseMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { MailboxState, ThreadRecord } from '../domain/mail-state.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { relativeTo } from '../domain/index-page.ts';
import { tooLargeReason } from '../domain/report.ts';
import type { ReportEntry } from '../domain/report.ts';
import { unwrapSafelinks } from '../domain/safelink.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { findLostFiles } from './find-lost-files.ts';
import { placeImages } from './place-images.ts';
import type { DriveReader, DriveReaderError, EmbeddedImage } from './ports/drive-reader.ts';
import type { Files, FilesError } from './ports/files.ts';
import type { RunFiles } from './record-rows.ts';
import { knownReasons } from './known-reasons.ts';
import { saveStateTwice } from './paced-states.ts';
import type { SavesState } from './paced-states.ts';
import type { Repairs } from './repairs.ts';
import type { SourceRun } from './sync-site.ts';
import type { Logger } from './ports/logger.ts';
import type { Progress } from './ports/progress.ts';

// What brings the pictures that version 0.3.0 left out: the disk, and no call to Microsoft 365.
export type BringPicturesDeps = SavesState & {
  // Where the notes are named that a one-time repair writes again.
  readonly repairs?: Pick<Repairs, 'name'>;
  // `saveState` saves at once: the sync that follows asks for the threads that a save names.
  readonly files: Files;
  readonly logger: Logger;
  readonly kbRoot: string;
  // A mailbox with thousands of workbooks takes minutes, so the counter shows each one.
  readonly progress: Pick<Progress, 'start' | 'begin' | 'step' | 'done'>;
  readonly localMarkdown: DriveReader['localMarkdown'];
  // Nothing when the disk does not say it.
  readonly sizeOf: (path: string) => Promise<number | undefined>;
  readonly localImages: (path: string) => Promise<Result<ReadonlyArray<EmbeddedImage>, DriveReaderError>>;
};

// `written` is the files below the card, and `refused` why the disk did not take one or did not give the card, which a
// later run tries again. A file that cannot be read is left as it is: another read of it gives the same.
type Done = { readonly written: ReadonlyArray<string>; readonly refused?: string; readonly tooLarge?: true };

// The pictures of a larger file take more than half a gigabyte of memory at one time. It is named, and left.
const MOST_BYTES = 20 * 1024 * 1024;

const LEFT_IN = `its pictures were left in the file: ${tooLargeReason(MOST_BYTES)}. To get them, copy the file out of the export folder and run ask-marcel-office-sync get with the path of the copy`;

type Refused = { readonly card: string; readonly reason: string };

const NOTHING: Done = { written: [] };

const refusedBy = (error: FilesError): Done => ({ written: [], refused: `${error.kind}: ${error.message}` });

const splitPath = (path: string): { readonly folder: string; readonly name: string } => {
  const at = path.lastIndexOf('/');
  return { folder: path.slice(0, at), name: path.slice(at + 1) };
};

const saved = async (deps: BringPicturesDeps, card: string, text: string, written: ReadonlyArray<string>): Promise<Done> => {
  const wrote = await deps.files.writeText(card, `${text.trimEnd()}\n`);
  return wrote.ok ? { written } : refusedBy(wrote.error);
};

const withPictures = async (deps: BringPicturesDeps, one: Pictureless, card: string): Promise<Done> => {
  if (((await deps.sizeOf(one.file)) ?? 0) > MOST_BYTES) return { written: [], tooLarge: true };
  const found = await deps.localImages(one.file);
  if (!found.ok) deps.logger.warn('pictures.unread', { path: one.file, cause: found.error.kind });
  if (!found.ok || found.value.length === 0) return NOTHING;
  const { folder, name } = splitPath(one.file);
  const placed = await placeImages(deps, folder, name, found.value);
  if (!placed.ok) return refusedBy(placed.error);
  // A run that was killed after the card and before the state wrote the links already.
  if (card.includes(placed.value.section.trim())) return { written: placed.value.paths };
  return saved(deps, one.card, `${card.trimEnd()}${placed.value.section}`, placed.value.paths);
};

const textBefore = (card: string): string => card.trimEnd().slice(0, -SCANNED_PDF_NOTE.length);

// The sentence that a PDF has no text layer can be false on the card of an attachment: its text, or the
// word that a password closes it or that it is damaged, takes its place. A real scan gets its pages.
const ofPdf = async (deps: BringPicturesDeps, one: Pictureless, card: string): Promise<Done> => {
  if (!saysNoTextLayer(card)) return card.includes(SCANNED_PDF_NOTE) ? withPictures(deps, one, card) : NOTHING;
  const text = await deps.localMarkdown(one.file);
  if (text.ok && text.value.trim().length > 0) return saved(deps, one.card, `${textBefore(card)}${unwrapSafelinks(text.value)}`, []);
  const said = text.ok ? card : saidWhyUnread(card, text.error);
  return said === card ? withPictures(deps, one, card) : saved(deps, one.card, said, []);
};

// A card that says itself what is missing is asked for again by its thread.
const SAID = 'Not all of it was read: ';

const bringOne = async (deps: BringPicturesDeps, one: Pictureless): Promise<Done> => {
  const card = await deps.files.readText(one.card);
  if (!card.ok) return card.error.kind === 'not-found' ? NOTHING : refusedBy(card.error);
  if (card.value.includes(SAID)) return NOTHING;
  return one.kind === 'pdf' ? ofPdf(deps, one, card.value) : withPictures(deps, one, card.value);
};

type Kept<S> = {
  readonly path: string;
  readonly parse: (raw: unknown) => Result<S, unknown>;
  readonly serialize: (state: S) => string;
  readonly filesOf: (state: S) => ReadonlyArray<ReadonlyArray<string>>;
  readonly fold: (state: S, brought: Brought) => S;
  // What else version 0.3.0 lost for good and the disk still tells, given back to the next sync. It is
  // looked for one time, and saved with the first mark of the pictures. Absent, there is nothing.
  readonly owe?: (state: S) => Promise<S>;
};

const loaded = async <S>(deps: BringPicturesDeps, kept: Kept<S>): Promise<S | undefined> => {
  const text = await deps.files.readText(kept.path);
  const raw = text.ok ? parseJson(text.value) : undefined;
  const state = raw?.ok === true ? kept.parse(raw.value) : undefined;
  return state?.ok === true ? state.value : undefined;
};

// Hands back the record as failed when the disk did not take it.
const save = async <S>(deps: BringPicturesDeps, kept: Kept<S>, state: S): Promise<ReportEntry | undefined> => {
  const wrote = await saveStateTwice(deps, kept.path, () => kept.serialize(state));
  if (wrote.ok) return undefined;
  deps.logger.warn('pictures.unsaved', { path: kept.path, cause: wrote.error.kind });
  const reason = `what the look for its missing pictures found could not be saved, and the next run looks again: ${wrote.error.kind}: ${wrote.error.message}`;
  return { path: relativeTo(deps.kbRoot, kept.path), reason };
};

const COUNTED = 'Pictures from the files on the disk';

// What is done is saved after so many files, so a run that is stopped goes on from there.
const SAVED_EVERY = 200;

// Enough for a disk that was full for a while. A file that the disk refuses each time is left after it.
const MOST_TRIES = 3;

type Outcome = { readonly brought: Brought; readonly refused: ReadonlyArray<Refused>; readonly tooLarge: ReadonlyArray<string> };

const bringAll = async (deps: BringPicturesDeps, work: ReadonlyArray<Pictureless>): Promise<Outcome> => {
  const brought = new Map<string, ReadonlyArray<string>>();
  const refused: Refused[] = [];
  const tooLarge: string[] = [];
  for (const one of work) {
    const { name } = splitPath(one.file);
    deps.progress.begin(name);
    const done = await bringOne(deps, one);
    deps.progress.step(name);
    if (done.refused !== undefined) refused.push({ card: one.card, reason: done.refused });
    if (done.tooLarge === true) tooLarge.push(one.file);
    brought.set(one.card, done.written);
  }
  return { brought, refused, tooLarge };
};

// The files still to look at, or refused so far, and how many runs before this one tried them.
const markOf = (tries: number, cards: ReadonlyArray<string>): PicturesMark =>
  cards.length === 0 ? { picturesBrought: true, picturesOwed: undefined } : { picturesOwed: { tries, cards } };

const workOf = <S extends PicturesMark>(kept: Kept<S>, state: S): ReadonlyArray<Pictureless> => {
  const all = kept.filesOf(state).flatMap(picturelessIn);
  const owed = state.picturesOwed;
  return owed === undefined ? all : all.filter((one) => owed.cards.includes(one.card));
};

// What the report says of the files that the pass left, and of the ones that the disk refused and a later
// run tries again. `inReport` is called when the notes are in what the source hands to the report. `unsaved` is why the
// disk did not take the record of what was found, which is in `failed` too.
export type BroughtNotes = PicturesToName & { readonly failed: ReadonlyArray<ReportEntry>; readonly inReport: () => void; readonly unsaved?: string };

// Beside what the look brought, the record that the disk refused.
const withRefused = (notes: BroughtNotes, refused: ReportEntry | undefined): BroughtNotes =>
  refused === undefined ? notes : { ...notes, failed: [...notes.failed, refused], unsaved: refused.reason };

const NO_NOTES: BroughtNotes = { skipped: [], failed: [], givenUp: [], inReport: () => undefined };

const NONE_TO_NAME: PicturesToName = { skipped: [], givenUp: [] };

const joined = (known: PicturesToName | undefined, more: Partial<PicturesToName>): Pick<PicturesMark, 'picturesToName'> => {
  const { skipped, givenUp } = known ?? NONE_TO_NAME;
  const next = { skipped: [...skipped, ...(more.skipped ?? [])], givenUp: [...givenUp, ...(more.givenUp ?? [])] };
  return next.skipped.length + next.givenUp.length === 0 ? {} : { picturesToName: next };
};

// What the state holds once a report named the files. Read again, because the sync wrote it since.
const settled = async <S extends PicturesMark>(deps: BringPicturesDeps, kept: Kept<S>): Promise<void> => {
  const state = await loaded(deps, kept);
  if (state?.picturesToName !== undefined) await save(deps, kept, { ...state, picturesToName: undefined });
};

type Pass<S> = { readonly state: S; readonly refused: ReadonlyArray<Refused> };

// What is still to look at, in parts. Each part is saved with the names of the files it left.
const lookedThrough = async <S extends PicturesMark>(deps: BringPicturesDeps, kept: Kept<S>, before: S, tries: number): Promise<Pass<S>> => {
  const work = workOf(kept, before);
  const refused: Refused[] = [];
  let state = before;
  if (work.length > 0) deps.progress.start(work.length, COUNTED);
  for (let at = 0; at < work.length; at += SAVED_EVERY) {
    const done = await bringAll(deps, work.slice(at, at + SAVED_EVERY));
    refused.push(...done.refused);
    const left = [...refused, ...work.slice(at + SAVED_EVERY)].map((one) => one.card);
    const skipped = done.tooLarge.map((path) => ({ path: relativeTo(deps.kbRoot, path), reason: LEFT_IN }));
    state = { ...kept.fold(state, done.brought), ...markOf(tries, left), ...joined(state.picturesToName, { skipped }) };
    if (at + SAVED_EVERY < work.length) await save(deps, kept, state);
  }
  if (work.length > 0) deps.progress.done();
  return { state, refused };
};

// One time for a source, before its sync, and again only for the files that the disk refused. A source
// with no state, or with one that cannot be read, is left to its sync.
const bring = async <S extends PicturesMark>(deps: BringPicturesDeps, kept: Kept<S>, inReport: (settle: () => Promise<void>) => void): Promise<BroughtNotes> => {
  const state = await loaded(deps, kept);
  if (state === undefined) return NO_NOTES;
  const named = { inReport: () => inReport(async () => settled(deps, kept)) };
  if (state.picturesBrought === true) return { ...NO_NOTES, ...state.picturesToName, ...named };
  const tries = state.picturesOwed?.tries ?? 0;
  const first = state.picturesOwed === undefined && kept.owe !== undefined ? await kept.owe(state) : state;
  const pass = await lookedThrough(deps, kept, first, tries);
  const over = tries + 1 >= MOST_TRIES;
  const entries = pass.refused.map(({ card, reason }) => ({ path: relativeTo(deps.kbRoot, card), reason: `its pictures could not be saved: ${reason}` }));
  const toName = joined(pass.state.picturesToName, over ? { givenUp: entries } : {});
  const refused = await save(deps, kept, { ...pass.state, ...markOf(tries + 1, over ? [] : pass.refused.map((one) => one.card)), ...toName });
  return withRefused({ ...NO_NOTES, ...toName.picturesToName, ...(over ? {} : { failed: entries }), ...named }, refused);
};

const filesOfThreads = (state: { readonly threads: Readonly<Record<string, ThreadRecord>> }): ReadonlyArray<ReadonlyArray<string>> =>
  Object.values(state.threads).map((thread) => thread.files ?? []);

const filesOfDays = (state: ChatsState): ReadonlyArray<ReadonlyArray<string>> =>
  Object.values(state.chats).flatMap((chat) => Object.values(chat.days).map((day) => day.held ?? []));

// The threads with a lost file are written again with all their files.
const lostIn = async (deps: BringPicturesDeps, root: string, threads: Readonly<Record<string, ThreadRecord>>): Promise<ReadonlyMap<string, LostFile>> => {
  const lost = await findLostFiles(deps, root, threads);
  const paths = Object.entries(threads).flatMap(([threadId, thread]) => (lost.has(threadId) ? filesOfThread(root, thread) : []));
  deps.repairs?.name(paths, await knownReasons(deps.files, root, paths));
  return lost;
};

// The sync writes nothing for chats filed in a zone this computer does not know, so neither does this.
export const readableChats = (raw: unknown): Result<ChatsState, unknown> => {
  const state = parseChatsState(raw);
  return state.ok && unknownChatZones(state.value).length > 0 ? err('unknown-zone') : state;
};

export type BringPictures = {
  readonly mailbox: (statePath: string) => Promise<BroughtNotes>;
  readonly group: (statePath: string) => Promise<BroughtNotes>;
  readonly chats: (statePath: string) => Promise<BroughtNotes>;
  // Takes the files out of the states whose names are in the report that was written.
  readonly reported: () => Promise<void>;
};

export const createBringPictures = (deps: BringPicturesDeps): BringPictures => {
  const waiting: Array<() => Promise<void>> = [];
  const inReport = (settle: () => Promise<void>): void => {
    waiting.push(settle);
  };
  return {
    mailbox: async (path) => {
      const owe = async (state: MailboxState): Promise<MailboxState> => mailboxOwingFiles(state, await lostIn(deps, dirname(path), state.threads));
      return bring(deps, { path, parse: parseMailboxState, serialize: serializeMailboxState, filesOf: filesOfThreads, fold: threadsWithBrought, owe }, inReport);
    },
    group: async (path) => {
      const owe = async (state: GroupState): Promise<GroupState> => owingFiles(state, await lostIn(deps, dirname(path), state.threads));
      return bring(deps, { path, parse: parseGroupState, serialize: serializeGroupState, filesOf: filesOfThreads, fold: threadsWithBrought, owe }, inReport);
    },
    chats: async (path) => bring(deps, { path, parse: readableChats, serialize: serializeChatsState, filesOf: filesOfDays, fold: chatsWithBrought }, inReport),
    reported: async () => {
      for (const settle of waiting.splice(0)) await settle();
    },
  };
};

// A sync with its pictures brought first, and the files that the disk refused named with what it says
// itself. A dry run writes nothing. The names of a sync that stops stay in its state too, so the next run gives them again.
// Why the disk refused the record of what was found is said on the screen too.
export const syncAfter = async <I extends Pick<RunFiles, 'beforeStop'> & { readonly dryRun: boolean }, E>(
  input: I,
  bringFirst: () => Promise<BroughtNotes>,
  sync: (input: I) => Promise<Result<SourceRun, E>>
): Promise<Result<SourceRun, E>> => {
  if (input.dryRun) return sync(input);
  const { skipped, failed, givenUp, inReport, unsaved } = await bringFirst();
  input.beforeStop?.({ notes: { skipped, failed, givenUp } });
  const done = await sync(input);
  if (!done.ok || skipped.length + failed.length + givenUp.length === 0) return done;
  inReport();
  const { summary, notes, source, remark } = done.value;
  const said = [remark, unsaved === undefined ? undefined : `${source}: ${unsaved}`].filter((line) => line !== undefined);
  return ok({
    ...done.value,
    ...(said.length === 0 ? {} : { remark: said.join('\n') }),
    summary: { ...summary, skipped: summary.skipped + skipped.length, failed: summary.failed + failed.length + givenUp.length },
    notes: { ...notes, skipped: [...notes.skipped, ...skipped], failed: [...notes.failed, ...failed], givenUp: [...notes.givenUp, ...givenUp] },
  });
};
