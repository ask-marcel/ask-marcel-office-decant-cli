import type { ReportEntry } from './report.ts';
import type { ChatRecord, ChatsState } from './chat-state.ts';
import { extensionOf } from './conversion-plan.ts';
import type { FileStores, ThreadRecord } from './mail-state.ts';

// Version 0.3.0 took a workbook without its pictures, and a scanned PDF without its pages, for whole when
// the source refused them. The file itself is beside its card, so they can be taken out of it on the disk.
export type Pictureless = { readonly file: string; readonly card: string; readonly kind: 'workbook' | 'pdf' };

const KINDS: Readonly<Record<string, Pictureless['kind']>> = { xlsx: 'workbook', xlsm: 'workbook', pdf: 'pdf' };

// Directly in the folder of what a message attached or linked: what a zip or a saved mail unpacked into
// is read without its pictures.
const CARRIED = /\/(?:_attachments|_linked)\/[^/]+$/;

export const picturelessIn = (files: ReadonlyArray<string>): ReadonlyArray<Pictureless> => {
  const held = new Set(files);
  return files.flatMap((file) => {
    const kind = KINDS[extensionOf(file) ?? ''];
    const card = `${file}.md`;
    if (kind === undefined || !CARRIED.test(file) || !held.has(card) || files.some((path) => path.startsWith(`${file}.media/`))) return [];
    return [{ file, card, kind }];
  });
};

// The files brought for each card, by the path of the card.
export type Brought = ReadonlyMap<string, ReadonlyArray<string>>;

const withBrought = (paths: ReadonlyArray<string>, brought: Brought): ReadonlyArray<string> => {
  const added = paths.flatMap((path) => brought.get(path) ?? []);
  return added.length === 0 ? paths : [...new Set([...paths, ...added])];
};

const mapped = <T>(records: Readonly<Record<string, T>>, change: (record: T) => T): Readonly<Record<string, T>> =>
  Object.fromEntries(Object.entries(records).map(([key, record]) => [key, change(record)]));

// Each record of the card names the new files too: a later write of the thread would take a file that no
// record names for one it no longer holds.
export const threadsWithBrought = <S extends FileStores & { readonly threads: Readonly<Record<string, ThreadRecord>> }>(state: S, brought: Brought): S => ({
  ...state,
  threads: mapped(state.threads, (thread) => (thread.files === undefined ? thread : { ...thread, files: withBrought(thread.files, brought) })),
  attachments: mapped(state.attachments, (record) => ({
    ...record,
    paths: withBrought(record.paths, brought),
    media: [...new Set([...record.media, ...(brought.get(record.primary) ?? [])])],
  })),
  linked: mapped(state.linked, (record) => ({ paths: withBrought(record.paths, brought) })),
});

export const chatsWithBrought = (state: ChatsState, brought: Brought): ChatsState => ({
  ...state,
  chats: mapped(state.chats, (chat: ChatRecord) => ({
    ...chat,
    days: mapped(chat.days, (day) => (day.held === undefined ? day : { ...day, held: withBrought(day.held, brought) })),
  })),
});

// `picturesBrought` is true once the pictures were looked for, which is one time for a source, and from
// the start for a source that this version writes first. Until then `picturesOwed` names the cards left to
// look at, once a run began, and how many runs tried them. `picturesToName` holds the files that the pass
// left for good, until a report names them. All are absent from a state of an older version. Additive, so
// the version of a state stays.
export type PicturesMark = {
  readonly picturesBrought?: boolean;
  readonly picturesOwed?: { readonly tries: number; readonly cards: ReadonlyArray<string> };
  readonly picturesToName?: PicturesToName;
};

export type PicturesToName = { readonly skipped: ReadonlyArray<ReportEntry>; readonly givenUp: ReadonlyArray<ReportEntry> };

export const PICTURES_BROUGHT: PicturesMark = { picturesBrought: true };

const owedOf = (raw: unknown): PicturesMark => {
  if (typeof raw !== 'object' || raw === null) return {};
  const tries: unknown = Reflect.get(raw, 'tries');
  const cards: unknown = Reflect.get(raw, 'cards');
  if (typeof tries !== 'number' || !Array.isArray(cards)) return {};
  return { picturesOwed: { tries, cards: cards.filter((card): card is string => typeof card === 'string') } };
};

const entriesOf = (raw: unknown): ReadonlyArray<ReportEntry> =>
  Array.isArray(raw) ? raw.filter((entry): entry is ReportEntry => typeof entry?.path === 'string' && typeof entry.reason === 'string') : [];

const toNameOf = (raw: unknown): PicturesMark => {
  if (typeof raw !== 'object' || raw === null) return {};
  const picturesToName = { skipped: entriesOf(Reflect.get(raw, 'skipped')), givenUp: entriesOf(Reflect.get(raw, 'givenUp')) };
  return picturesToName.skipped.length + picturesToName.givenUp.length === 0 ? {} : { picturesToName };
};

export const picturesMarkOf = (raw: Readonly<Record<string, unknown>>): PicturesMark => ({
  ...(raw['picturesBrought'] === true ? PICTURES_BROUGHT : owedOf(raw['picturesOwed'])),
  ...toNameOf(raw['picturesToName']),
});
