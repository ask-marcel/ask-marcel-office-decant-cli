import { parseMailFolders } from '../domain/mail-folder.ts';
import type { MailFolder } from '../domain/mail-folder.ts';
import { parseMailDelta } from '../domain/mail-message.ts';
import type { MailDeltaPage, MailMessage } from '../domain/mail-message.ts';
import type { MessageHeader } from '../domain/root-message-id.ts';
import { KEEP_QUOTED, quotedPart } from '../domain/library-hints.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import type { AttachmentKind, LinkedFile, MailAttachment, MailReader, MailReaderError, UnopenedLink } from '../use-cases/ports/mail-reader.ts';
import { convertedText, fileAttachmentOf, mediaOf, openLink, textFrom } from './drive-reader-marcel.ts';
import type { ConvertBytes, MarcelCall } from './drive-reader-marcel.ts';
import { everyEntry, everyPage } from './every-page.ts';
import type { PageRequest } from './every-page.ts';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export const readString = (value: unknown, key: string): string | undefined => {
  if (!isRecord(value)) return undefined;
  const found = value[key];
  return typeof found === 'string' ? found : undefined;
};

export const listOf = (value: unknown): ReadonlyArray<unknown> => (isRecord(value) && Array.isArray(value['value']) ? value['value'] : []);

export const toBytes = (value: unknown): Result<Uint8Array, MailReaderError> => {
  const base64 = readString(value, 'base64');
  if (base64 !== undefined) return ok(new Uint8Array(Buffer.from(base64, 'base64')));
  const text = readString(value, 'text');
  return text === undefined ? err({ kind: 'permanent', message: 'Graph returned no bytes' }) : ok(new TextEncoder().encode(text));
};

// Graph returns the RFC headers as a list of name/value pairs rather than a map, since a name can
// repeat. A pair missing either half is dropped: a header with no value says nothing.
const headersOf = (value: unknown): ReadonlyArray<MessageHeader> => {
  if (!isRecord(value) || !Array.isArray(value['internetMessageHeaders'])) return [];
  return value['internetMessageHeaders'].flatMap((entry) => {
    const name = readString(entry, 'name');
    const headerValue = readString(entry, 'value');
    return name === undefined || headerValue === undefined ? [] : [{ name, value: headerValue }];
  });
};

const KIND_BY_TYPE: Readonly<Partial<Record<string, AttachmentKind>>> = {
  '#microsoft.graph.itemAttachment': 'item',
  '#microsoft.graph.referenceAttachment': 'reference',
};

// Graph returns the discriminator whatever the select asks for, and a shape it does not name is a
// file: that is the common case and the only one carrying bytes.
const kindOf = (value: unknown): AttachmentKind => KIND_BY_TYPE[readString(value, '@odata.type') ?? ''] ?? 'file';

export const toAttachment = (value: unknown): MailAttachment | undefined => {
  const id = readString(value, 'id');
  const name = readString(value, 'name');
  if (id === undefined || name === undefined || !isRecord(value)) return undefined;
  const size = value['size'];
  return {
    kind: kindOf(value),
    id,
    name,
    contentType: readString(value, 'contentType') ?? '',
    size: typeof size === 'number' ? size : 0,
    isInline: value['isInline'] === true,
    contentId: readString(value, 'contentId') ?? '',
  };
};

// What a mail or a group post is converted with: the full body, and the one line where its quoted
// part starts. The library refuses `markQuoted` without `keepQuoted`.
export const WITH_QUOTED_PART = { keepQuoted: 'true', markQuoted: 'true' } as const;

// The library's own default select leaves `contentId` out, so an inline image would arrive with no
// way to tell which `cid:` in the body it answers to. The cast is what Graph requires to reach a
// field that only file attachments carry, and it is the same string the library uses internally.
const ATTACHMENT_FIELDS = 'id,name,contentType,size,isInline,microsoft.graph.fileAttachment/contentId';

const linkedFileOf = (value: unknown, url: string): LinkedFile | undefined => {
  const driveId = readString(value, 'driveId');
  const itemId = readString(value, 'itemId');
  return driveId === undefined || itemId === undefined ? undefined : { url, driveId, itemId, name: readString(value, 'name') ?? itemId };
};

// The address without what a sharing link carries after it, which says nothing to a reader.
const withoutQuery = (url: string): string => url.split(/[?#]/, 1)[0] ?? url;

// The library hands back a link that the source refused inside a success, with the message of the error
// and no kind, so nothing tells a busy Graph from a file nobody shared. Such a link is opened by itself:
// the call waits out a busy Graph, and its error has a kind.
const openedLink = async (call: MarcelCall, url: string): Promise<LinkedFile | UnopenedLink | undefined> => {
  const raw = await openLink(call, url);
  if (raw.ok) return linkedFileOf(raw.value, url);
  const elsewhere = raw.error.kind === 'permanent' && raw.error.elsewhere === true;
  return { url, name: withoutQuery(url), ...(elsewhere ? { reason: raw.error.message } : { error: raw.error }) };
};

// The library opens the first links of a message, and counts the others.
const linksLeft = (value: Record<string, unknown>, read: number): ReadonlyArray<UnopenedLink> => {
  const left = value['skippedCount'];
  return typeof left === 'number' && left > 0 ? [{ name: `links after the first ${read} (${left})`, reason: `only the first ${read} links of a message are opened` }] : [];
};

// The links of one message, as `extract-sharepoint-links-in-mail` and its sibling for a group post give
// them.
export const linksOf = async (call: MarcelCall, value: unknown): Promise<ReadonlyArray<LinkedFile | UnopenedLink>> => {
  if (!isRecord(value) || !Array.isArray(value['links'])) return [];
  const links: Array<LinkedFile | UnopenedLink> = [];
  for (const entry of value['links']) {
    const url = readString(entry, 'url') ?? '';
    const link = linkedFileOf(entry, url) ?? (await openedLink(call, url));
    if (link !== undefined) links.push(link);
  }
  return [...links, ...linksLeft(value, value['links'].length)];
};

// The two addresses `/me` gives for the signed-in mailbox, in lower case since an address matches
// whatever its case, and each one once. A sign-in name that is not an address is left out, and so is
// a `mail` an account with no mailbox licence leaves empty.
export const addressesOf = (value: unknown): ReadonlyArray<string> => {
  const named = [readString(value, 'mail'), readString(value, 'userPrincipalName')].filter((entry): entry is string => entry?.includes('@') === true);
  return [...new Set(named.map((entry) => entry.toLowerCase()))].sort(compareText);
};

// The new Outlook on the web serves mail from `outlook.cloud.microsoft`, with the same paths as
// `outlook.office.com`. `resolve-mail-link` 2.8.0 accepts only the older hosts: remove this when the
// library accepts the new one.
const NEW_OUTLOOK_HOST = 'outlook.cloud.microsoft';

const libraryHostOf = (url: string): string => {
  const address = URL.parse(url);
  if (address?.hostname !== NEW_OUTLOOK_HOST) return url;
  address.hostname = 'outlook.office.com';
  return address.href;
};

// An Outlook address holds the id in the form Exchange gives it, which is base64 with `/` and `+`.
// Graph gives the same id with `-` and `_`, and reads a `/` as the end of a segment of the request
// path. An id in the Graph form holds neither character, so it comes back as it came: the library
// can make this change itself later with no harm.
const graphIdOf = (messageId: string): string => messageId.replaceAll('/', '-').replaceAll('+', '_');

// How many messages a folder delta asks for on each page, the first and every one after it.
const DELTA_PAGE_SIZE = '100';

// What a sweep reads each message with: enough to group it into its conversation, and what a thread
// is written again for when it changes (its folder, flag, categories, importance and read state, and
// the time Graph last changed it, which is how an edited draft shows).
const SWEEP_FIELDS = 'id,conversationId,subject,receivedDateTime,hasAttachments,from,toRecipients,parentFolderId,flag,categories,importance,isRead,lastModifiedDateTime';

// What a thread reads each of its messages with: the same, and what the note and the message index
// show besides. Kept off the sweep, which reads every message of every folder on a first run.
const THREAD_FIELDS = `${SWEEP_FIELDS},ccRecipients,internetMessageId,isDraft,bodyPreview,webLink`;

const messagesOf = (raw: unknown): Result<MailDeltaPage, MailReaderError> => {
  const page = parseMailDelta(raw);
  return page.ok ? ok(page.value) : err({ kind: 'permanent', message: page.error.message });
};

// `convertBytes` converts a file attachment in a child process with a time limit. Absent, the library
// converts it inside this process.
export const createMailReaderFromCall = (call: MarcelCall, convertBytes?: ConvertBytes): MailReader => {
  const delta = async (name: string, params: Record<string, string>): Promise<Result<MailDeltaPage, MailReaderError>> => {
    const raw = await call(name, params);
    return raw.ok ? messagesOf(raw.value) : raw;
  };

  // A folder on a page nobody asks for is never swept, and all of its mail is missing without a word.
  const foldersOf = async (request: PageRequest): Promise<Result<ReadonlyArray<MailFolder>, MailReaderError>> => {
    const pages = await everyPage(call, request, parseMailFolders);
    return pages.ok ? ok(pages.value.flat()) : pages;
  };

  const textOf = async (name: string, params: Record<string, string>): Promise<Result<string, MailReaderError>> => {
    const raw = await call(name, params);
    return raw.ok ? ok(readString(raw.value, 'text') ?? '') : raw;
  };

  // An attached mail is converted by the library: its text is a converted file, and not a message.
  const attachedText = async (name: string, params: Record<string, string>): Promise<Result<string, MailReaderError>> => {
    const raw = await call(name, params);
    return raw.ok ? ok(convertedText(raw.value)) : raw;
  };

  const bytesOf = async (name: string, params: Record<string, string>): Promise<Result<Uint8Array, MailReaderError>> => {
    const raw = await call(name, params);
    return raw.ok ? toBytes(raw.value) : raw;
  };

  return {
    // `includeHiddenFolders` on both, since 2.4.0. Graph hides folders flagged hidden from a listing
    // by default, and an Outlook client can hide any folder, so the mail in one was invisible to the
    // sweep: not skipped, not reported, never seen. A sync means all of the mail. The nested call
    // takes it as well, a hidden folder having children of its own.
    listFolders: () => foldersOf({ name: 'list-mail-folders', params: { top: '200', includeHiddenFolders: 'true' } }),
    listChildFolders: (folderId) => foldersOf({ name: 'list-mail-child-folders', params: { mailFolderId: folderId, top: '200', includeHiddenFolders: 'true' } }),
    // `top` is safe since ask-marcel-office-cli 2.3.0: it is sent as `Prefer: odata.maxpagesize`, a
    // page-size hint that pages correctly, not the `$top` that used to read as "sync complete" and
    // drop the rest of the folder. A page of 100 cuts round trips on a large folder while keeping
    // each response small; paging continues through `nextLink` if Graph caps the page lower.
    // The day goes as the one filter this delta takes, on the day a message was received, counted in
    // UTC as the run counts it. Sent once: Graph keeps it in the cursors it hands back.
    folderDelta: async (folderId, since) =>
      delta('list-mail-folder-messages-delta', {
        mailFolderId: folderId,
        top: DELTA_PAGE_SIZE,
        select: SWEEP_FIELDS,
        ...(since === undefined ? {} : { filter: `receivedDateTime ge ${since}T00:00:00Z` }),
      }),
    // The same size again on every page after the first. Graph honours a page-size preference only on
    // the request that carries it, so a cursor followed bare comes back ten messages at a time: a
    // sweep of a large folder took ten times the round trips it asked for. Ignored before 2.8.0.
    deltaFrom: async (cursor) => delta('next-page', { url: cursor, top: DELTA_PAGE_SIZE }),
    // A page hint of 100 rather than the ten Graph gives by default, which is safe here in a way it is
    // not on a delta: this is an ordinary collection, so a page smaller than asked for still answers
    // with a cursor, which is followed.
    conversation: async (conversationId) => {
      const pages = await everyPage(call, { name: 'list-conversation-messages', params: { conversationId, top: '100', select: THREAD_FIELDS } }, messagesOf);
      if (!pages.ok) return pages;
      const messages: MailMessage[] = [];
      for (const page of pages.value) {
        if (!page.ok) return page;
        messages.push(...page.value.messages);
      }
      return ok(messages);
    },
    // The default projection leaves `internetMessageHeaders` out, and it is reachable through no
    // other command: `list-conversation-messages` does not document returning it. One call per
    // conversation, on its oldest message, is what this costs.
    messageHeaders: async (messageId) => {
      const raw = await call('get-mail-message', { messageId, select: 'internetMessageHeaders' });
      return raw.ok ? ok(headersOf(raw.value)) : raw;
    },
    messageOfLink: async (url) => {
      const raw = await call('resolve-mail-link', { url: libraryHostOf(url) });
      if (!raw.ok) return raw;
      const messageId = readString(raw.value, 'messageId');
      return messageId === undefined ? err({ kind: 'permanent', message: 'the address names no message' }) : ok(graphIdOf(messageId));
    },
    conversationOf: async (messageId) => {
      const raw = await call('get-mail-message', { messageId, select: 'conversationId' });
      if (!raw.ok) return raw;
      const conversationId = readString(raw.value, 'conversationId');
      return conversationId === undefined ? err({ kind: 'permanent', message: 'the message names no conversation' }) : ok(conversationId);
    },
    // `/me/messages` holds the mail of every folder. In an OData text a quote is written two times,
    // and a Message-ID can hold one.
    conversationsOfInternetMessageId: async (internetMessageId) => {
      const params = { filter: `internetMessageId eq '${internetMessageId.replaceAll("'", "''")}'`, select: 'conversationId' };
      return everyEntry(call, { name: 'list-mail-messages', params }, (copy) => readString(copy, 'conversationId'));
    },
    ownAddresses: async () => {
      const raw = await call('get-current-user', { select: 'mail,userPrincipalName' });
      return raw.ok ? ok(addressesOf(raw.value)) : raw;
    },
    // Graph takes a well-known name in place of the id of a folder, in each language, and the library
    // has no call that reads one folder: one message of the folder names its parent. One page only.
    wellKnownFolderId: async (name) => {
      const raw = await call('list-mail-folder-messages', { mailFolderId: name, top: '1', select: 'parentFolderId' });
      return raw.ok ? ok(listOf(raw.value).flatMap((message) => readString(message, 'parentFolderId') ?? [])[0]) : raw;
    },
    // The full body, with the line of the library where its quoted part starts: the thread keeps the
    // quoted part below a marker of its own (`quoted-part.ts`).
    messageMarkdown: async (messageId) => textOf('convert-mail-to-markdown', { messageId, ...WITH_QUOTED_PART }),
    attachments: (messageId) => everyEntry(call, { name: 'list-mail-attachments', params: { messageId, select: ATTACHMENT_FIELDS } }, toAttachment),
    attachmentMarkdown: async (messageId, attachmentId) => {
      if (convertBytes === undefined) return attachedText('convert-mail-attachment-to-markdown', { messageId, attachmentId, includeMetadata: 'true' });
      const raw = await call('get-mail-attachment', { messageId, attachmentId });
      if (!raw.ok) return raw;
      const file = fileAttachmentOf(raw.value);
      if (file === undefined) return attachedText('convert-mail-attachment-to-markdown', { messageId, attachmentId, includeMetadata: 'true', ...KEEP_QUOTED });
      return textFrom(await convertBytes(file.bytes, file.name, { includeMetadata: 'true', ...quotedPart(file.name) }));
    },
    attachmentPdf: async (messageId, attachmentId) => bytesOf('convert-mail-attachment-to-pdf', { messageId, attachmentId }),
    attachmentBytes: async (messageId, attachmentId) => bytesOf('get-mail-attachment', { messageId, attachmentId }),
    attachmentImages: async (messageId, attachmentId) => {
      const raw = await call('extract-mail-attachment-images', { messageId, attachmentId });
      return raw.ok ? ok(mediaOf(raw.value)) : raw;
    },
    sharepointLinks: async (messageId) => {
      const raw = await call('extract-sharepoint-links-in-mail', { messageId });
      return raw.ok ? ok(await linksOf(call, raw.value)) : raw;
    },
  };
};
