import type { ChatsState } from './chat-state.ts';
import { unpackedArchivesIn } from './carried-mails.ts';
import { extensionOf } from './conversion-plan.ts';
import { withoutFrontMatter } from './front-matter.ts';
import { largeSheets, oldLosses } from './library-hints.ts';
import type { AttachmentRecord, RetryRecord, ThreadRecord } from './mail-state.ts';

// The card of a file that a message attached or linked, or that a chat shared. What a zip or a saved mail
// unpacked into sits in a folder below, and is made whole from the disk, with the card of the zip.
const CARD = /\/(?:_attachments|_linked)\/[^/]+\.md$/;

export const cardsOf = (files: ReadonlyArray<string>): ReadonlyArray<string> => {
  const ofArchives = new Set(unpackedArchivesIn(files).map(({ card }) => card));
  return [...new Set(files)].filter((path) => CARD.test(path) && !ofArchives.has(path));
};

const fileOf = (card: string): string => card.slice(0, -'.md'.length);

// Version 0.3.0 left a part of a file out of its card and kept nothing else that holds it: the mails that a mail
// quoted, or the table of a CSV. A workbook is beside its card, so nothing of it is lost. Of a saved mail it lost the
// text files, and no card shows that, so each one counts.
export const lacksPart = (card: string, text: string, files: ReadonlySet<string>): boolean => {
  const losses = oldLosses(text);
  return extensionOf(fileOf(card)) === 'eml' || losses.includes('quoted') || (losses.includes('table') && !files.has(fileOf(card)));
};

// How many files a zip or a saved mail unpacked into the folder that has the name of its card.
const partsOf = (card: string, held: ReadonlyArray<string>): number => {
  const file = fileOf(card);
  return new Set(held.filter((path) => path.startsWith(`${file.slice(0, file.lastIndexOf('.'))}/`))).size;
};

export type CardRead = { readonly card: string; readonly before: string; readonly now: string };
export type HeldFiles = { readonly before: ReadonlyArray<string>; readonly now: ReadonlyArray<string> };

// A card that a second read made better: its words are other ones or it has more files than before, and it has no part
// left to open elsewhere.
export const isRepaired = ({ card, before, now }: CardRead, held: HeldFiles): boolean => {
  const isOther = withoutFrontMatter(now) !== withoutFrontMatter(before) || partsOf(card, held.now) > partsOf(card, held.before);
  return isOther && oldLosses(now).length === 0 && largeSheets(now).length === 0;
};

const ATTACHED = '/_attachments/';

const LEFT_OUT = 'an earlier version left out a part of its text';

type Threads = {
  readonly threads: Readonly<Record<string, ThreadRecord>>;
  readonly attachments: Readonly<Record<string, AttachmentRecord>>;
  readonly retry: Readonly<Record<string, RetryRecord>>;
};

type Versions = Readonly<Record<string, string>>;

// The versions of the linked documents without those of the cards, so that each of these is pulled again. A name
// from before the names were cut to the disk does not tell its card: then every document is pulled again.
const withoutVersions = (versions: Versions | undefined, links: Versions | undefined, cut: ReadonlyArray<string>): Versions | undefined => {
  const linked = cut.filter((card) => card.includes('/_linked/'));
  if (versions === undefined || linked.length === 0) return versions;
  const names = new Set(linked.map((card) => fileOf(card.slice(card.lastIndexOf('/') + 1))));
  const keys = new Set(Object.entries(links ?? {}).flatMap(([key, name]) => (names.has(name) ? [key] : [])));
  return keys.size < names.size ? {} : Object.fromEntries(Object.entries(versions).filter(([key]) => !keys.has(key)));
};

const cutIn = (files: ReadonlyArray<string>, cards: ReadonlySet<string>): ReadonlyArray<string> => cardsOf(files).filter((card) => cards.has(card));

// The card of a stored file. A saved mail is stored in a folder of its own, beside its card.
const cardOf = ({ name, primary }: AttachmentRecord): string => `${primary.slice(0, primary.lastIndexOf(ATTACHED) + ATTACHED.length)}${name}.md`;

const without = <T>(records: Readonly<Record<string, T>>, ids: ReadonlySet<string>): Readonly<Record<string, T>> =>
  Object.fromEntries(Object.entries(records).filter(([id]) => !ids.has(id)));

// The state with which the next sync writes each thread of these cards again, as a note of an older form, and reads
// these files again. It does so one time, with the tries of any other thread. Until a file comes, its card stays.
export const threadsAskedAgain = <S extends Threads>(state: S, cards: ReadonlySet<string>): S => {
  const again = Object.entries(state.threads).flatMap(([threadId, thread]) => {
    const cut = cutIn([...(thread.files ?? []), ...thread.attachments], cards);
    if (cut.length === 0) return [];
    return [
      [
        threadId,
        {
          ...thread,
          form: undefined,
          linkedVersions: withoutVersions(thread.linkedVersions, thread.links, cut),
        },
      ] as const,
    ];
  });
  const attachments = Object.entries(state.attachments).map(([hash, record]) => [hash, cards.has(cardOf(record)) ? { ...record, lost: LEFT_OUT } : record] as const);
  return {
    ...state,
    threads: { ...state.threads, ...Object.fromEntries(again) },
    attachments: Object.fromEntries(attachments),
    retry: without(state.retry, new Set(again.map(([threadId]) => threadId))),
  };
};

// The same for the chats: a day of these cards is made again, so its chat is read back to it.
export const chatsAskedAgain = (state: ChatsState, cards: ReadonlySet<string>): ChatsState => {
  const again = Object.entries(state.chats).flatMap(([chatId, chat]) => {
    const days = Object.entries(chat.days).flatMap(([day, filed]) => {
      const cut = cutIn(filed.held ?? [], cards);
      return cut.length === 0
        ? []
        : [
            [
              day,
              {
                ...filed,
                hash: '',
                versions: withoutVersions(filed.versions, filed.links, cut),
              },
            ] as const,
          ];
    });
    return days.length === 0
      ? []
      : [
          [
            chatId,
            {
              ...chat,
              lastMessageAt: '',
              days: { ...chat.days, ...Object.fromEntries(days) },
            },
          ] as const,
        ];
  });
  const retry = state.retry === undefined ? undefined : without(state.retry, new Set(again.map(([chatId]) => chatId)));
  return {
    ...state,
    chats: { ...state.chats, ...Object.fromEntries(again) },
    retry,
  };
};
