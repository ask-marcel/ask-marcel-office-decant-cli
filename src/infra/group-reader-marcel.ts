import { parseGroupPost, parseGroupThread, refParts } from '../domain/group-thread.ts';
import type { GroupThread } from '../domain/group-thread.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { GroupReader, GroupSummary } from '../use-cases/ports/group-reader.ts';
import type { MailReaderError } from '../use-cases/ports/mail-reader.ts';
import { fileAttachmentOf, mediaOf, textFrom } from './drive-reader-marcel.ts';
import type { ConvertBytes, MarcelCall } from './drive-reader-marcel.ts';
import { WITH_QUOTED_PART, addressesOf, listOf, readString, toAttachment, toBytes, toLinks } from './mail-reader-marcel.ts';

// A group inbox reads through the same commands a person would run. 2.5.0 had no group equivalent
// for three of them, so a post's attachment reached its text and stopped there; 2.6.0 landed all
// three as siblings of the mail commands, sharing their pipeline, and they are called below with the
// same mapping the mail adapter uses. A post now carries what a message carries.

const UNIFIED = 'Unified';

// Graph pages a thread listing with its own next link, which is the cursor `next-page` follows.
const nextLinkOf = (value: unknown): string | undefined => readString(value, '@odata.nextLink');

export const groupsOf = (raw: unknown): ReadonlyArray<GroupSummary> =>
  listOf(raw).flatMap((entry: unknown) => {
    const id = readString(entry, 'id');
    const mail = readString(entry, 'mail');
    const types = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>)['groupTypes'] : undefined;
    const unified = Array.isArray(types) && types.includes(UNIFIED);
    return id === undefined || mail === undefined || !unified ? [] : [{ id, name: readString(entry, 'displayName') ?? mail, mail }];
  });

const NEWEST_FIRST = 'lastDeliveredDateTime desc';

const PAGE_SIZE = '50';

// `convertBytes` converts a file attached to a post in a child process with a time limit. Absent, the
// library converts it inside this process.
export const createGroupReaderFromCall = (call: MarcelCall, convertBytes?: ConvertBytes): GroupReader => {
  const textOf = async (name: string, params: Record<string, string>): Promise<Result<string, MailReaderError>> => {
    const raw = await call(name, params);
    return raw.ok ? ok(readString(raw.value, 'text') ?? '') : raw;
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

  const threadsPage = async (
    name: string,
    params: Record<string, string>
  ): Promise<Result<{ readonly threads: ReadonlyArray<GroupThread>; readonly next?: string }, MailReaderError>> => {
    const raw = await call(name, params);
    if (!raw.ok) return raw;
    const threads = listOf(raw.value).flatMap((entry: unknown) => {
      const thread = parseGroupThread(entry);
      if (thread === undefined) return [];
      topics.set(thread.id, thread);
      return [thread];
    });
    const next = nextLinkOf(raw.value);
    return ok(next === undefined ? { threads } : { threads, next });
  };

  const postsOf = async (ref: string): Promise<Result<ReadonlyArray<MailMessage>, MailReaderError>> => {
    const parts = refParts(ref);
    if (parts === undefined) return err({ kind: 'permanent', message: `not a group thread reference: ${ref}` });
    const raw = await call('list-group-thread-posts', { groupId: parts.groupId, threadId: parts.threadId });
    if (!raw.ok) return raw;
    const thread = topics.get(parts.threadId) ?? { id: parts.threadId, topic: '', lastDelivered: '', hasAttachments: false };
    return ok(
      listOf(raw.value).flatMap((entry: unknown) => {
        const post = parseGroupPost(entry, thread, parts.groupId);
        return post === undefined ? [] : [post];
      })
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
    listGroups: async () => {
      const raw = await call('list-my-memberships', {});
      return raw.ok ? ok(groupsOf(raw.value)) : raw;
    },
    // The first page is asked of the listing, and each page after it of `next-page`, which is the one
    // command that takes a next link: the listing refuses it. The `seen` set is the guard the other
    // sweeps keep, since a link pointing at itself would otherwise page forever.
    threads: async (groupId) => {
      const found: GroupThread[] = [];
      const seen = new Set<string>();
      let next: { readonly name: string; readonly params: Record<string, string> } | undefined = {
        name: 'list-group-threads',
        params: { groupId, orderby: NEWEST_FIRST, top: PAGE_SIZE },
      };
      while (next !== undefined) {
        const page: Result<{ readonly threads: ReadonlyArray<GroupThread>; readonly next?: string }, MailReaderError> = await threadsPage(next.name, next.params);
        if (!page.ok) return page;
        found.push(...page.value.threads);
        const link = page.value.next;
        next = link === undefined || seen.has(link) ? undefined : { name: 'next-page', params: { url: link } };
        if (link !== undefined) seen.add(link);
      }
      return ok(found);
    },
    conversation: postsOf,
    messageMarkdown: async (ref) =>
      forPost(ref, (parts) => textOf('convert-group-post-to-markdown', { groupId: parts.groupId, threadId: parts.threadId, postId: parts.postId, ...WITH_QUOTED_PART })),
    attachments: async (ref) =>
      forPost(ref, async (parts) => {
        const raw = await call('list-group-post-attachments', { groupId: parts.groupId, threadId: parts.threadId, postId: parts.postId });
        return raw.ok ? ok(listOf(raw.value).flatMap(toAttachment)) : raw;
      }),
    attachmentMarkdown: async (ref, attachmentId) =>
      forPost(ref, async (parts) => {
        const params = { groupId: parts.groupId, threadId: parts.threadId, postId: parts.postId, attachmentId };
        if (convertBytes === undefined) return textOf('convert-group-post-attachment-to-markdown', params);
        const raw = await call('get-group-post-attachment', params);
        if (!raw.ok) return raw;
        const file = fileAttachmentOf(raw.value);
        return file === undefined ? textOf('convert-group-post-attachment-to-markdown', params) : textFrom(await convertBytes(file.bytes, file.name, {}));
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
        return raw.ok ? ok(toLinks(raw.value)) : raw;
      }),
  };
};
