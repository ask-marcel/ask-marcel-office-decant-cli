import { parseGroupPost, parseGroupThread, refParts } from '../domain/group-thread.ts';
import type { GroupThread } from '../domain/group-thread.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { KEEP_QUOTED, quotedPart } from '../domain/library-hints.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { GroupReader, GroupSummary } from '../use-cases/ports/group-reader.ts';
import type { MailReaderError } from '../use-cases/ports/mail-reader.ts';
import { convertedText, fileAttachmentOf, mediaOf, textFrom } from './drive-reader-marcel.ts';
import type { ConvertBytes, MarcelCall } from './drive-reader-marcel.ts';
import { everyEntry } from './every-page.ts';
import { WITH_QUOTED_PART, addressesOf, linksOf, readString, toAttachment, toBytes } from './mail-reader-marcel.ts';

// A group inbox reads through the same commands a person would run. 2.5.0 had no group equivalent
// for three of them, so a post's attachment reached its text and stopped there; 2.6.0 landed all
// three as siblings of the mail commands, sharing their pipeline, and they are called below with the
// same mapping the mail adapter uses. A post now carries what a message carries.

const UNIFIED = 'Unified';

const groupOf = (entry: unknown): GroupSummary | undefined => {
  const id = readString(entry, 'id');
  const mail = readString(entry, 'mail');
  const types = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>)['groupTypes'] : undefined;
  const unified = Array.isArray(types) && types.includes(UNIFIED);
  return id === undefined || mail === undefined || !unified ? undefined : { id, name: readString(entry, 'displayName') ?? mail, mail };
};

const NEWEST_FIRST = 'lastDeliveredDateTime desc';

const PAGE_SIZE = '50';

// `convertBytes` converts a file attached to a post in a child process with a time limit. Absent, the
// library converts it inside this process.
export const createGroupReaderFromCall = (call: MarcelCall, convertBytes?: ConvertBytes): GroupReader => {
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

  // The topic of a thread is not on its posts, and Graph has no command answering for one thread by
  // id, so it is remembered as the sweep lists it. Every read of a post follows a listing of the
  // threads holding it, which is the order `syncGroup` works in; a topic that was never listed
  // leaves the post unnamed rather than failing, and the thread's own folder still names it.
  const topics = new Map<string, GroupThread>();

  const postsOf = async (ref: string): Promise<Result<ReadonlyArray<MailMessage>, MailReaderError>> => {
    const parts = refParts(ref);
    if (parts === undefined) return err({ kind: 'permanent', message: `not a group thread reference: ${ref}` });
    const thread = topics.get(parts.threadId) ?? { id: parts.threadId, topic: '', lastDelivered: '', hasAttachments: false };
    return everyEntry(call, { name: 'list-group-thread-posts', params: { groupId: parts.groupId, threadId: parts.threadId } }, (entry) =>
      parseGroupPost(entry, thread, parts.groupId)
    );
  };

  const forPost = async <T>(
    ref: string,
    read: (parts: { groupId: string; threadId: string; postId: string }) => Promise<Result<T, MailReaderError>>
  ): Promise<Result<T, MailReaderError>> => {
    const parts = refParts(ref);
    return parts === undefined ? err({ kind: 'permanent', message: `not a group post reference: ${ref}` }) : read(parts);
  };

  return {
    // The same read as the mailbox's: the address you send from, and the one you sign in with.
    ownAddresses: async () => {
      const raw = await call('get-current-user', { select: 'mail,userPrincipalName' });
      return raw.ok ? ok(addressesOf(raw.value)) : raw;
    },
    listGroups: () => everyEntry(call, { name: 'list-my-memberships', params: {} }, groupOf),
    threads: async (groupId) => {
      const listed = await everyEntry(call, { name: 'list-group-threads', params: { groupId, orderby: NEWEST_FIRST, top: PAGE_SIZE } }, parseGroupThread);
      for (const thread of listed.ok ? listed.value : []) topics.set(thread.id, thread);
      return listed;
    },
    conversation: postsOf,
    messageMarkdown: async (ref) =>
      forPost(ref, (parts) => textOf('convert-group-post-to-markdown', { groupId: parts.groupId, threadId: parts.threadId, postId: parts.postId, ...WITH_QUOTED_PART })),
    attachments: async (ref) =>
      forPost(ref, (parts) =>
        everyEntry(call, { name: 'list-group-post-attachments', params: { groupId: parts.groupId, threadId: parts.threadId, postId: parts.postId } }, toAttachment)
      ),
    attachmentMarkdown: async (ref, attachmentId) =>
      forPost(ref, async (parts) => {
        const params = { groupId: parts.groupId, threadId: parts.threadId, postId: parts.postId, attachmentId };
        if (convertBytes === undefined) return attachedText('convert-group-post-attachment-to-markdown', { ...params, includeMetadata: 'true' });
        const raw = await call('get-group-post-attachment', params);
        if (!raw.ok) return raw;
        const file = fileAttachmentOf(raw.value);
        if (file === undefined) return attachedText('convert-group-post-attachment-to-markdown', { ...params, includeMetadata: 'true', ...KEEP_QUOTED });
        return textFrom(await convertBytes(file.bytes, file.name, { includeMetadata: 'true', ...quotedPart(file.name) }));
      }),
    attachmentBytes: async (ref, attachmentId) =>
      forPost(ref, (parts) => bytesOf('get-group-post-attachment', { groupId: parts.groupId, threadId: parts.threadId, postId: parts.postId, attachmentId })),
    attachmentPdf: async (ref, attachmentId) =>
      forPost(ref, (parts) => bytesOf('convert-group-post-attachment-to-pdf', { groupId: parts.groupId, threadId: parts.threadId, postId: parts.postId, attachmentId })),
    attachmentImages: async (ref, attachmentId) =>
      forPost(ref, async (parts) => {
        const raw = await call('extract-group-post-attachment-images', { groupId: parts.groupId, threadId: parts.threadId, postId: parts.postId, attachmentId });
        return raw.ok ? ok(mediaOf(raw.value)) : raw;
      }),
    sharepointLinks: async (ref) =>
      forPost(ref, async (parts) => {
        const raw = await call('extract-sharepoint-links-in-group-post', { groupId: parts.groupId, threadId: parts.threadId, postId: parts.postId });
        return raw.ok ? ok(await linksOf(call, raw.value)) : raw;
      }),
  };
};
