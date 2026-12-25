import type { ChatsState } from './chat-state.ts';
import { MAX_CONVERSION_ATTEMPTS } from './retry-policy.ts';
import { unpackedArchivesIn } from './carried-mails.ts';
import { extensionOf } from './conversion-plan.ts';
import { withoutFrontMatter } from './front-matter.ts';
import { largeSheets, oldLosses } from './library-hints.ts';
import { textOfLinked } from './link-card.ts';
import type { AttachmentRecord, RetryRecord, ThreadRecord } from './mail-state.ts';
import { holdsRawHtml } from './saved-mail.ts';
import { textOfStored } from './thread-card.ts';
import { hasWrongLetters } from './wrong-letters.ts';

// The card of a file that a message or an event carried, or that a message or a chat linked to. What a zip or a saved mail
// unpacked into sits in a folder below, and is made whole from the disk, with the card of the zip.
const CARD = /(?:\/_attachments|\/_linked|\.attachments)\/[^/]+\.md$/;

const IN_A_MEETING = /\.attachments\/[^/]+$/;

export const cardsOf = (files: ReadonlyArray<string>): ReadonlyArray<string> => {
  const ofArchives = new Set(unpackedArchivesIn(files).map(({ card }) => card));
  return [...new Set(files)].filter((path) => CARD.test(path) && !ofArchives.has(path));
};

export const fileOf = (card: string): string => card.slice(0, -'.md'.length);

// Version 0.3.0 left a part of a file out of its card and kept nothing else that holds it: the mails that a mail
// quoted, or the table of a CSV. A workbook is beside its card, so nothing of it is lost. Of a saved mail it lost the
// text files, and no card shows that, so each one counts. Of one in a meeting it lost none. A table or a page that it
// read in the wrong character set lacks its letters.
export const lacksPart = (card: string, text: string, files: ReadonlySet<string>): boolean => {
  const losses = oldLosses(text);
  return (
    (extensionOf(fileOf(card)) === 'eml' && !IN_A_MEETING.test(card)) ||
    losses.includes('quoted') ||
    (losses.includes('table') && !files.has(fileOf(card))) ||
    hasWrongLetters(fileOf(card), text)
  );
};

// How many files a saved mail brought, in the folder that has the name of its card. The note of each does not count.
const broughtBy = (card: string, held: ReadonlyArray<string>): number => {
  const file = fileOf(card);
  const folder = `${file.slice(0, file.lastIndexOf('.'))}/`;
  return new Set(held.filter((path) => path.startsWith(folder) && !path.endsWith('.md') && !path.slice(folder.length).includes('/'))).size;
};

const showsLoss = (card: string, text: string): boolean =>
  oldLosses(text).length > 0 || [textOfStored(text), textOfLinked(text)].some(holdsRawHtml) || hasWrongLetters(fileOf(card), text);

export type CardRead = { readonly card: string; readonly before: string; readonly now: string };
export type HeldFiles = { readonly before: ReadonlyArray<string>; readonly now: ReadonlyArray<string> };

// A card that a second read made better: it said that a part was left out, or held raw HTML, and has other words now, or
// it brought more files than before. It has no part left to open elsewhere. Other words alone are no repair, since this
// version also names the files of each saved mail.
export const isRepaired = ({ card, before, now }: CardRead, held: HeldFiles): boolean => {
  const isBetter = showsLoss(card, before) && withoutFrontMatter(now) !== withoutFrontMatter(before);
  return (
    (isBetter || broughtBy(card, held.now) > broughtBy(card, held.before)) && oldLosses(now).length === 0 && largeSheets(now).length === 0 && !hasWrongLetters(fileOf(card), now)
  );
};

const ATTACHED = '/_attachments/';

export const LEFT_OUT = 'an earlier version left out a part of its text';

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
                again: true as const,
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

// The days of the chats that version 0.3.0 gave up for a file, marked as the ones that this version writes again.
export const chatsGivenUp = (state: ChatsState): ChatsState => ({
  ...state,
  chats: Object.fromEntries(
    Object.entries(state.chats).map(([chatId, chat]) => {
      if ((state.retry?.[chatId]?.attempts ?? 0) < MAX_CONVERSION_ATTEMPTS) return [chatId, chat] as const;
      const days = Object.entries(chat.days).map(([day, filed]) => [day, filed.hash === '' ? { ...filed, again: true as const } : filed] as const);
      return [chatId, { ...chat, days: Object.fromEntries(days) }] as const;
    })
  ),
});
