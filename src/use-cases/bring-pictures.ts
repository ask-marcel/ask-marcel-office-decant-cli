import { chatsWithBrought, picturelessIn, threadsWithBrought } from '../domain/brought-pictures.ts';
import type { Brought, Pictureless, PicturesMark } from '../domain/brought-pictures.ts';
import { parseChatsState, serializeChatsState, unknownChatZones } from '../domain/chat-state.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import { parseGroupState, serializeGroupState } from '../domain/group-state.ts';
import { SCANNED_PDF_NOTE, saidWhyUnread, saysNoTextLayer } from '../domain/kb-document.ts';
import { parseMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import { err } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { unwrapSafelinks } from '../domain/safelink.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { placeImages } from './place-images.ts';
import type { DriveReader, DriveReaderError, EmbeddedImage } from './ports/drive-reader.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';

// What brings the pictures that version 0.3.0 left out: the disk, and no call to Microsoft 365.
export type BringPicturesDeps = {
  readonly files: Files;
  readonly logger: Logger;
  readonly localMarkdown: DriveReader['localMarkdown'];
  readonly localImages: (path: string) => Promise<Result<ReadonlyArray<EmbeddedImage>, DriveReaderError>>;
};

// `written` is the files below the card, and `failed` a disk that refused a write, which the next run
// tries again. A file that cannot be read is left as it is: another read of it gives the same.
type Done = { readonly written: ReadonlyArray<string>; readonly failed: boolean };

const NOTHING: Done = { written: [], failed: false };

const splitPath = (path: string): { readonly folder: string; readonly name: string } => {
  const at = path.lastIndexOf('/');
  return { folder: path.slice(0, at), name: path.slice(at + 1) };
};

const saved = async (deps: BringPicturesDeps, card: string, text: string, written: ReadonlyArray<string>): Promise<Done> => {
  const wrote = await deps.files.writeText(card, `${text.trimEnd()}\n`);
  return wrote.ok ? { written, failed: false } : { written: [], failed: true };
};

const withPictures = async (deps: BringPicturesDeps, one: Pictureless, card: string): Promise<Done> => {
  const found = await deps.localImages(one.file);
  if (!found.ok) deps.logger.warn('pictures.unread', { path: one.file, cause: found.error.kind });
  if (!found.ok || found.value.length === 0) return NOTHING;
  const { folder, name } = splitPath(one.file);
  const placed = await placeImages(deps, folder, name, found.value);
  if (!placed.ok) return { written: [], failed: true };
  // A run that was killed after the card and before the state wrote the links already.
  if (card.includes(`](./${name}.media/`)) return { written: placed.value.paths, failed: false };
  return saved(deps, one.card, `${card.trimEnd()}${placed.value.section}`, placed.value.paths);
};

const textBefore = (card: string): string => card.trimEnd().slice(0, -SCANNED_PDF_NOTE.length);

// The sentence that a PDF has no text layer can be false on the card of an attachment: its text, or the
// word that a password closes it, takes its place. A real scan gets its pages.
const ofPdf = async (deps: BringPicturesDeps, one: Pictureless, card: string): Promise<Done> => {
  if (!saysNoTextLayer(card)) return card.includes(SCANNED_PDF_NOTE) ? withPictures(deps, one, card) : NOTHING;
  const text = await deps.localMarkdown(one.file);
  if (text.ok && text.value.trim().length > 0) return saved(deps, one.card, `${textBefore(card)}${unwrapSafelinks(text.value)}`, []);
  if (!text.ok && text.error.kind === 'protected') return saved(deps, one.card, saidWhyUnread(card, text.error), []);
  return withPictures(deps, one, card);
};

// A card that says itself what is missing is asked for again by its thread.
const SAID = 'Not all of it was read: ';

const bringOne = async (deps: BringPicturesDeps, one: Pictureless): Promise<Done> => {
  const card = await deps.files.readText(one.card);
  if (!card.ok || card.value.includes(SAID)) return NOTHING;
  return one.kind === 'pdf' ? ofPdf(deps, one, card.value) : withPictures(deps, one, card.value);
};

type Kept<S> = {
  readonly path: string;
  readonly parse: (raw: unknown) => Result<S, unknown>;
  readonly serialize: (state: S) => string;
  readonly filesOf: (state: S) => ReadonlyArray<ReadonlyArray<string>>;
  readonly fold: (state: S, brought: Brought) => S;
};

const loaded = async <S>(deps: BringPicturesDeps, kept: Kept<S>): Promise<S | undefined> => {
  const text = await deps.files.readText(kept.path);
  const raw = text.ok ? parseJson(text.value) : undefined;
  const state = raw?.ok === true ? kept.parse(raw.value) : undefined;
  return state?.ok === true ? state.value : undefined;
};

// One time for a source, before its sync. A source with no state, or with one that cannot be read, is
// left to its sync.
const bring = async <S extends PicturesMark>(deps: BringPicturesDeps, kept: Kept<S>): Promise<void> => {
  const state = await loaded(deps, kept);
  if (state === undefined || state.picturesBrought === true) return;
  const brought = new Map<string, ReadonlyArray<string>>();
  let failed = false;
  for (const one of kept.filesOf(state).flatMap(picturelessIn)) {
    const done = await bringOne(deps, one);
    failed = failed || done.failed;
    if (done.written.length > 0) brought.set(one.card, done.written);
  }
  const next = kept.fold(state, brought);
  const wrote = await deps.files.writeText(kept.path, kept.serialize(failed ? next : { ...next, picturesBrought: true }));
  if (!wrote.ok) deps.logger.warn('pictures.unsaved', { path: kept.path, cause: wrote.error.kind });
};

const filesOfThreads = (state: { readonly threads: Readonly<Record<string, ThreadRecord>> }): ReadonlyArray<ReadonlyArray<string>> =>
  Object.values(state.threads).map((thread) => thread.files ?? []);

const filesOfDays = (state: ChatsState): ReadonlyArray<ReadonlyArray<string>> =>
  Object.values(state.chats).flatMap((chat) => Object.values(chat.days).map((day) => day.held ?? []));

// The sync writes nothing for chats filed in a zone this computer does not know, so neither does this.
const readableChats = (raw: unknown): Result<ChatsState, unknown> => {
  const state = parseChatsState(raw);
  return state.ok && unknownChatZones(state.value).length > 0 ? err('unknown-zone') : state;
};

export type BringPictures = {
  readonly mailbox: (statePath: string) => Promise<void>;
  readonly group: (statePath: string) => Promise<void>;
  readonly chats: (statePath: string) => Promise<void>;
};

export const createBringPictures = (deps: BringPicturesDeps): BringPictures => ({
  mailbox: async (path) => bring(deps, { path, parse: parseMailboxState, serialize: serializeMailboxState, filesOf: filesOfThreads, fold: threadsWithBrought }),
  group: async (path) => bring(deps, { path, parse: parseGroupState, serialize: serializeGroupState, filesOf: filesOfThreads, fold: threadsWithBrought }),
  chats: async (path) => bring(deps, { path, parse: readableChats, serialize: serializeChatsState, filesOf: filesOfDays, fold: chatsWithBrought }),
});

// A sync with its pictures brought first. A dry run writes nothing.
export const syncAfter = async <I extends { readonly dryRun: boolean }, R>(input: I, bringFirst: () => Promise<void>, sync: (input: I) => Promise<R>): Promise<R> => {
  if (!input.dryRun) await bringFirst();
  return sync(input);
};
