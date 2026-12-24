import { parseChat } from '../domain/chat.ts';
import type { Chat } from '../domain/chat.ts';
import { conversionParts, partMarkdown, withMarkdown } from '../domain/chat-markdown.ts';
import { chatMessageHtml, parseChatMessage } from '../domain/chat-message.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { ChatReader, ChatReaderError } from '../use-cases/ports/chat-reader.ts';
import type { EmbeddedImage } from '../use-cases/ports/drive-reader.ts';
import { openLink } from './drive-reader-marcel.ts';
import type { ConvertBytes, MarcelCall } from './drive-reader-marcel.ts';
import { readString } from './mail-reader-marcel.ts';

// Chats read through the Teams substrate, not Graph: the token the library holds has no `Chat.Read`,
// so Graph refuses `/chats/{id}/messages`. The substrate is Microsoft's own, undocumented, and has a
// token of its own that the library renews from the sign-in it shares with Graph.

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const listAt = (value: unknown, key: string): ReadonlyArray<unknown> => (isRecord(value) && Array.isArray(value[key]) ? value[key] : []);

// The page size the Teams client itself asks for.
const CHATS_PAGE = '100';

// The library cuts a message at 4096 characters unless told a limit. A million is past any message
// Teams accepts, and keeps the slim projection, which is the part of the answer it documents.
const WHOLE_MESSAGE = '1000000';

// A sign-in the substrate refuses says nothing about the sign-in every other source runs on. Named
// `auth`, it would end an update for the sources after the chats, which have nothing to do with it.
// The remedy is in the message already: the call adds the sign-in command when a new sign-in cures it.
const TEAMS_REFUSED = 'Teams did not accept the sign-in for chats';

const chatsOnly = (error: ChatReaderError): ChatReaderError => (error.kind === 'auth' ? { kind: 'permanent', message: `${TEAMS_REFUSED}: ${error.message}` } : error);

// Where a paged answer goes on from, when it says there is more. A place the walk already went on
// from would page for ever, so it ends the walk.
const onwardFrom = (page: unknown, more: string, cursor: string, seen: Set<string>): string | undefined => {
  const next = isRecord(page) && page[more] === true ? readString(page, cursor) : undefined;
  if (next === undefined || seen.has(next)) return undefined;
  seen.add(next);
  return next;
};

const toPicture = (entry: unknown): ReadonlyArray<EmbeddedImage> => {
  const path = readString(entry, 'path');
  const base64 = readString(entry, 'base64');
  return path === undefined || base64 === undefined ? [] : [{ path, bytes: new Uint8Array(Buffer.from(base64, 'base64')) }];
};

// The library reads an HTML file above 1 MB as plain text, so a read goes to it in parts well under.
const PART_BYTES = 500_000;

// The library tells the kind of a file by its extension.
const HTML_NAME = 'chat.html';

// A message as it was read, and the HTML it has to convert, when it has any.
type ReadMessage = { readonly message: ChatMessage; readonly html: string | undefined };

const readMessage = (entry: unknown, ownId: string | undefined): ReadonlyArray<ReadMessage> => {
  const message = parseChatMessage(entry, ownId);
  return message === undefined ? [] : [{ message, html: chatMessageHtml(entry) }];
};

const HISTORY = 'list-teams-chat-history';

// `convertBytes` converts the HTML of the messages to markdown in a child process with a time limit.
// Absent, as in a test of the calls alone, each message keeps the plain words read off its HTML.
export const createChatReaderFromCall = (call: MarcelCall, convertBytes?: ConvertBytes): ChatReader => {
  const substrate = async (name: string, params: Record<string, string>, once = false): Promise<Result<unknown, ChatReaderError>> => {
    const raw = await call(name, params, false, once);
    return raw.ok ? raw : err(chatsOnly(raw.error));
  };

  // The markdown of each message, in the order asked. A conversion that fails, or hands back a
  // document that is not the one it was given, leaves its messages with none: they keep their plain
  // words, and the read is no worse than it was without the conversion.
  const markdownOf = async (htmls: ReadonlyArray<string | undefined>): Promise<ReadonlyArray<string | undefined>> => {
    const texts: Array<string | undefined> = htmls.map(() => undefined);
    if (convertBytes === undefined) return texts;
    for (const part of conversionParts(htmls, PART_BYTES)) {
      const raw = await convertBytes(new TextEncoder().encode(part.html), HTML_NAME, {});
      const markdown = raw.ok ? readString(raw.value, 'text') : undefined;
      const sections = markdown === undefined ? undefined : partMarkdown(part, markdown);
      part.at.forEach((at, place) => {
        texts[at] = sections?.[place];
      });
    }
    return texts;
  };

  // Who is signed in, asked of Graph once for the reader: the chats and the messages both need it.
  let signedIn: Promise<Result<unknown, ChatReaderError>> | undefined;
  const me = async (): Promise<Result<unknown, ChatReaderError>> => {
    signedIn ??= call('get-current-user', { select: 'id' });
    return signedIn;
  };

  // The first page of a chat asked for with no retry, when nothing follows it: it is the whole read, or it
  // was refused. Nothing when Teams answers and has more.
  const onlyPage = async (start: Record<string, string>): Promise<Result<unknown, ChatReaderError> | undefined> => {
    const page = await substrate(HISTORY, { ...start, maxPages: '1' }, true);
    return page.ok && isRecord(page.value) && page.value['hasMore'] === true ? undefined : page;
  };

  return {
    // Who is signed in is asked of Graph first: it is what takes them off the members a chat is named
    // by, and a sign-in that lapsed for every source shows here as what it is.
    listChats: async (cutShort) => {
      const own = await me();
      if (!own.ok) return own;
      const ownId = readString(own.value, 'id');
      const chats: Chat[] = [];
      const seen = new Set<string>();
      let params: Record<string, string> | undefined = { pageSize: CHATS_PAGE };
      while (params !== undefined) {
        const page = await substrate('list-teams-chats-with-messages', params);
        if (!page.ok) return page;
        const listed = listAt(page.value, 'chats');
        chats.push(...listed.flatMap((entry) => parseChat(entry, ownId) ?? []));
        const next = onwardFrom(page.value, 'hasMoreData', 'continuationToken', seen);
        if (next === undefined && listed.length >= Number(CHATS_PAGE) && isRecord(page.value) && page.value['hasMoreData'] === true) cutShort?.();
        params = next === undefined ? undefined : { pageSize: CHATS_PAGE, continuationToken: next };
      }
      return ok(chats);
    },
    // The library walks twenty pages a call and says when there is more: the walk goes on from the
    // state it hands back, until it says there is none.
    // A read that does not know who is signed in still reads: its messages only do not say whose they are.
    // Asked `once`, one page is asked for with no retry. When Teams answers it and has more, the whole
    // read follows with its retries: a long chat takes many pages, and one refused page would end it.
    messages: async (chatId, since, once) => {
      const own = await me();
      const ownId = own.ok ? readString(own.value, 'id') : undefined;
      const read: ReadMessage[] = [];
      const seen = new Set<string>();
      const always = { chatId, skipSystem: 'true', maxContentChars: WHOLE_MESSAGE };
      const start: Record<string, string> = since === undefined ? always : { ...always, since: `${since}T00:00:00Z` };
      const only = once === true ? await onlyPage(start) : undefined;
      let params: Record<string, string> | undefined = start;
      while (params !== undefined) {
        const page: Result<unknown, ChatReaderError> = only ?? (await substrate(HISTORY, params));
        if (!page.ok) return page;
        read.push(...listAt(page.value, 'messages').flatMap((entry) => readMessage(entry, ownId)));
        const next = onwardFrom(page.value, 'hasMore', 'nextSyncState', seen);
        params = next === undefined ? undefined : { ...always, syncState: next };
      }
      // Teams also hands back a message written before the day when it changed after it. One message
      // is not its day, so it is left out, as the port says.
      const kept = since === undefined ? read : read.filter(({ message }) => message.sent >= since);
      const texts = await markdownOf(kept.map(({ html }) => html));
      return ok(kept.map(({ message }, at) => withMarkdown(message, texts[at])));
    },
    pictures: async (chatId, messageId) => {
      const raw = await substrate('extract-teams-chat-message-images', { chatId, messageId });
      return raw.ok ? ok(listAt(raw.value, 'media').flatMap(toPicture)) : raw;
    },
    // On Graph and the sign-in every other source uses, so its errors stay as they come.
    fileLink: async (file) => {
      const raw = await openLink(call, file.url);
      if (!raw.ok) return raw;
      const driveId = readString(raw.value, 'driveId');
      const itemId = readString(raw.value, 'itemId');
      if (driveId === undefined || itemId === undefined) return err({ kind: 'permanent', message: 'the link did not lead to a file in a library' });
      return ok({ url: readString(raw.value, 'webUrl') ?? file.url, driveId, itemId, name: readString(raw.value, 'name') ?? file.name });
    },
  };
};
