import type { MailFolder } from '../domain/mail-folder.ts';
import type { MailDeltaPage, MailMessage } from '../domain/mail-message.ts';
import type { MessageHeader } from '../domain/root-message-id.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { EmbeddedImage } from '../use-cases/ports/drive-reader.ts';
import type { AttachmentKind, LinkedFile, MailAttachment, MailReader, MailReaderError } from '../use-cases/ports/mail-reader.ts';
import type { UnopenedLink } from '../use-cases/ports/mail-reader.ts';

// Only an inline image carries a content id, so a seed states one when the test is about that and
// leaves it out otherwise.
export type MailAttachmentSeed = Omit<MailAttachment, 'contentId' | 'kind'> & { readonly contentId?: string; readonly kind?: AttachmentKind };

export type MailReaderSeed = {
  readonly folders?: ReadonlyArray<MailFolder>;
  readonly children?: Readonly<Record<string, ReadonlyArray<MailFolder>>>;
  // Delta pages served in order across every folder, the way a run consumes them.
  readonly pages?: ReadonlyArray<MailDeltaPage>;
  readonly conversations?: Readonly<Record<string, ReadonlyArray<MailMessage>>>;
  // The message each address in Outlook on the web points at.
  readonly messageLinks?: Readonly<Record<string, string>>;
  // The conversation of each copy of a mail, by the Message-ID that the copies carry.
  readonly messageIds?: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly bodies?: Readonly<Record<string, string>>;
  // The RFC headers one message carries. A message with none named here carries none, which is what
  // a thread's own root message looks like.
  readonly headers?: Readonly<Record<string, ReadonlyArray<MessageHeader>>>;
  readonly attachments?: Readonly<Record<string, ReadonlyArray<MailAttachmentSeed>>>;
  // Keyed by attachment id, so one attachment can convert to nothing while its bytes still arrive.
  readonly attachmentTexts?: Readonly<Record<string, string>>;
  // The bytes an attachment really holds, for a test about what is inside a file rather than around it.
  readonly attachmentRaw?: Readonly<Record<string, string>>;
  readonly links?: Readonly<Record<string, ReadonlyArray<LinkedFile>>>;
  // The links of a message that did not lead to a file, after the ones that did.
  readonly unopened?: Readonly<Record<string, ReadonlyArray<UnopenedLink>>>;
  // The addresses the mailbox sends from. None unless a test is about which messages it sent.
  readonly own?: ReadonlyArray<string>;
  // Keyed by attachment id, the way the texts are, so one document can hold pictures and another not.
  readonly attachmentImages?: Readonly<Record<string, ReadonlyArray<EmbeddedImage>>>;
  readonly failWith?: MailReaderError;
  readonly failMessages?: Readonly<Record<string, MailReaderError>>;
  // Fails only the listing of what a message carried, leaving its body readable.
  readonly failAttachmentList?: MailReaderError;
  // Fails one kind of call only, keyed by its name, so a single guard can be exercised alone.
  readonly failCalls?: Readonly<Record<string, MailReaderError>>;
  // What each well-known folder gives, by its well-known name: its id, or an error. A name not here is
  // an empty folder, which gives no id.
  readonly wellKnown?: Readonly<Record<string, string | MailReaderError>>;
};

const CONVERSATION_ID_REFUSED: MailReaderError = {
  kind: 'permanent',
  status: 400,
  message: "ErrorInvalidOperation: ConversationId isn't supported in the context of this operation.",
};

// `days` is the day each sweep from the start was asked from, `all` when none: kept beside the calls,
// so a test about the day reads it here and every other test reads the calls as before.
export type MailReaderFake = MailReader & { readonly calls: Array<string>; readonly days: Array<string> };

export const createMailReaderFake = (seed: MailReaderSeed = {}): MailReaderFake => {
  const calls: string[] = [];
  const days: string[] = [];
  let pageIndex = 0;
  const nextPage = (): MailDeltaPage => {
    const page = seed.pages?.[pageIndex];
    pageIndex += 1;
    return page ?? { messages: [], skipped: 0 };
  };
  const forMessage = <T>(messageId: string, label: string, value: T): Result<T, MailReaderError> => {
    calls.push(`${label}:${messageId}`);
    const failure = seed.failMessages?.[messageId] ?? seed.failWith;
    return failure ? err(failure) : ok(value);
  };
  return {
    calls,
    days,
    listFolders: async () => (seed.failWith ? err(seed.failWith) : ok(seed.folders ?? [])),
    listChildFolders: async (folderId) => {
      const refused = seed.failCalls?.['listChildFolders'] ?? seed.failWith;
      return refused ? err(refused) : ok(seed.children?.[folderId] ?? []);
    },
    folderDelta: async (folderId, since) => {
      calls.push(`folderDelta:${folderId}`);
      days.push(`${folderId}:${since ?? 'all'}`);
      const refused = seed.failCalls?.['folderDelta'] ?? seed.failWith;
      return refused ? err(refused) : ok(nextPage());
    },
    deltaFrom: async (cursor) => {
      calls.push(`deltaFrom:${cursor}`);
      const refused = seed.failCalls?.['deltaFrom'] ?? seed.failWith;
      return refused ? err(refused) : ok(nextPage());
    },
    conversation: async (conversationId) => {
      calls.push(`conversation:${conversationId}`);
      const refused = seed.failCalls?.['conversation'] ?? seed.failWith;
      return refused ? err(refused) : ok(seed.conversations?.[conversationId] ?? []);
    },
    messageMarkdown: async (messageId) => {
      const refused = seed.failCalls?.['messageMarkdown'];
      return refused ? err(refused) : forMessage(messageId, 'body', seed.bodies?.[messageId] ?? `body of ${messageId}`);
    },
    attachments: async (messageId) => {
      if (seed.failAttachmentList) {
        calls.push(`attachments:${messageId}`);
        return err(seed.failAttachmentList);
      }
      const listed = (seed.attachments?.[messageId] ?? []).map((entry) => ({ ...entry, contentId: entry.contentId ?? '', kind: entry.kind ?? ('file' as const) }));
      return forMessage(messageId, 'attachments', listed);
    },
    attachmentMarkdown: async (messageId, attachmentId) => {
      const refused = seed.failCalls?.['attachmentMarkdown'];
      return refused ? err(refused) : forMessage(messageId, `attachmentMarkdown:${attachmentId}`, seed.attachmentTexts?.[attachmentId] ?? `converted ${attachmentId}`);
    },
    attachmentPdf: async (messageId, attachmentId) => {
      const refused = seed.failCalls?.['attachmentPdf'];
      return refused ? err(refused) : forMessage(messageId, `attachmentPdf:${attachmentId}`, new TextEncoder().encode(`%PDF ${attachmentId}`));
    },
    attachmentBytes: async (messageId, attachmentId) => {
      const refused = seed.failCalls?.['attachmentBytes'];
      const raw = seed.attachmentRaw?.[attachmentId] ?? `bytes ${attachmentId}`;
      return refused ? err(refused) : forMessage(messageId, `attachmentBytes:${attachmentId}`, new TextEncoder().encode(raw));
    },
    attachmentImages: async (messageId, attachmentId) => {
      const refused = seed.failCalls?.['attachmentImages'];
      return refused ? err(refused) : forMessage(messageId, `attachmentImages:${attachmentId}`, seed.attachmentImages?.[attachmentId] ?? []);
    },
    ownAddresses: async () => {
      const refused = seed.failCalls?.['ownAddresses'];
      return refused ? err(refused) : ok(seed.own ?? []);
    },
    wellKnownFolderId: async (name) => {
      calls.push(`wellKnownFolderId:${name}`);
      const given = seed.wellKnown?.[name];
      return typeof given === 'object' ? err(given) : ok(given);
    },
    messageOfLink: async (url) => {
      const found = seed.messageLinks?.[url];
      return found === undefined ? err({ kind: 'permanent', message: 'the address names no message' }) : ok(found);
    },
    conversationsOfInternetMessageId: async (internetMessageId) => {
      calls.push(`conversationsOfInternetMessageId:${internetMessageId}`);
      const refused = seed.failCalls?.['conversationsOfInternetMessageId'] ?? seed.failWith;
      return refused ? err(refused) : ok(seed.messageIds?.[internetMessageId] ?? []);
    },
    conversationOf: async (messageId) => {
      calls.push(`conversationOf:${messageId}`);
      if (seed.failWith) return err(seed.failWith);
      // Graph refuses the id of a conversation where the id of a message goes, with a 400, not a 404.
      if (Object.hasOwn(seed.conversations ?? {}, messageId)) return err(CONVERSATION_ID_REFUSED);
      const found = Object.entries(seed.conversations ?? {}).find(([, messages]) => messages.some((held) => held.id === messageId));
      return found === undefined ? err({ kind: 'permanent', status: 404, message: 'The specified object was not found in the store.' }) : ok(found[0]);
    },
    messageHeaders: async (messageId) => {
      const refused = seed.failCalls?.['messageHeaders'];
      return refused ? err(refused) : forMessage(messageId, 'headers', seed.headers?.[messageId] ?? []);
    },
    sharepointLinks: async (messageId) => {
      const refused = seed.failCalls?.['sharepointLinks'];
      const unopened = seed.unopened?.[messageId];
      if (unopened !== undefined) return forMessage(messageId, 'links', [...(seed.links?.[messageId] ?? []), ...unopened]);
      return refused ? err(refused) : forMessage(messageId, 'links', seed.links?.[messageId] ?? []);
    },
  };
};
