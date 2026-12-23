import { canonicalCursor } from './utilities/graph-cursor.ts';
import { compareText } from './utilities/compare-text.ts';
import { unreadPartOf } from './unread-part.ts';
import type { UnreadPart } from './unread-part.ts';

// One message of a post, the root or a reply, as the rows of the change file compare it: when Graph
// last changed it, when its text was last edited (empty when never), whether it was deleted, and who
// wrote it. `mine` is absent while the read does not know who is signed in.
export type PostMessage = {
  readonly id: string;
  readonly modified: string;
  readonly edited: string;
  readonly deleted: boolean;
  readonly writerId: string;
  readonly mine?: boolean;
};

// One root post in a channel of a Microsoft Team, as the channel delta answers for it. Only what
// the sync needs to decide and to file: the post and its replies are rendered by the library, so
// the body travels here only as far as a preview to name the file by.
export type ChannelPost = {
  readonly id: string;
  readonly subject: string;
  readonly author: string;
  readonly created: string;
  // Moved by an edit and by a reply, since a fresh reply updates its root. This is what says the
  // document on disk is behind, and the day the document is filed under.
  readonly lastModified: string;
  readonly deleted: boolean;
  // A real link, which Graph gives for a channel post where it gives none for a mail or a task.
  readonly webUrl: string;
  readonly preview: string;
  // The root and then each reply, oldest first. Absent when the delta was read without the replies.
  readonly messages?: ReadonlyArray<PostMessage>;
  // Why some of its replies could not be read. The post then has no `messages`: a part of them would read
  // as replies that are gone.
  readonly unread?: UnreadPart;
};

export type PostsDeltaPage = { readonly posts: ReadonlyArray<ChannelPost>; readonly nextLink?: string; readonly deltaLink?: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const readString = (value: unknown, key: string): string | undefined => {
  if (!isRecord(value)) return undefined;
  const found = value[key];
  return typeof found === 'string' ? found : undefined;
};

// What a person or an app wrote, as opposed to a member added, a channel renamed, or a call. Graph
// names the first `message` and everything else something else.
const MESSAGE = 'message';

// A reply is reached through its root: the delta reports the root when a reply lands, and the root
// renders its replies beneath it, so a reply on its own would be written twice.
const isRootPost = (raw: Record<string, unknown>): boolean => raw['messageType'] === MESSAGE && (raw['replyToId'] === null || raw['replyToId'] === undefined);

// A person signs a post through `from.user`; an app, through `from.application`.
const authorOf = (raw: Record<string, unknown>): string => {
  const from = raw['from'];
  return readString(isRecord(from) ? from['user'] : undefined, 'displayName') ?? readString(isRecord(from) ? from['application'] : undefined, 'displayName') ?? '';
};

const PREVIEW_LENGTH = 80;
const TAGS = /<[^<>]+>/g;
// A map, not an object: an object also answers for `constructor`, which every object has, and a
// body that wrote `&constructor;` read as the text of a function.
const ENTITIES: ReadonlyMap<string, string> = new Map(Object.entries({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }));
const NAMED_ENTITY = /&([a-z]+);/gi;

// Enough of the body to name the file by: the first line with the markup gone. The body itself is
// not read here, since the library renders the whole thread and a second reading would drift.
const previewOf = (body: unknown): string => {
  const text = (readString(body, 'content') ?? '')
    .replace(TAGS, '\n')
    .replace(NAMED_ENTITY, (match, name: string) => ENTITIES.get(name.toLowerCase()) ?? match)
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return (text ?? '').slice(0, PREVIEW_LENGTH);
};

const fieldOf = (raw: unknown, key: string): unknown => (isRecord(raw) ? raw[key] : undefined);

const messageOf = (raw: unknown, id: string): PostMessage => ({
  id,
  modified: readString(raw, 'lastModifiedDateTime') ?? '',
  edited: readString(raw, 'lastEditedDateTime') ?? '',
  deleted: readString(raw, 'deletedDateTime') !== undefined,
  writerId: readString(fieldOf(fieldOf(raw, 'from'), 'user'), 'id') ?? '',
});

const replyOf = (raw: unknown): ReadonlyArray<PostMessage> => {
  const id = readString(raw, 'id');
  return id === undefined ? [] : [messageOf(raw, id)];
};

// Graph inlines the replies of a post when the delta is read with them, in an order it does not
// promise, and leaves the field out when it is not.
const messagesOf = (raw: Record<string, unknown>, id: string): Pick<ChannelPost, 'messages' | 'unread'> => {
  const unread = unreadPartOf(raw);
  if (unread !== undefined) return { unread };
  const replies = raw['replies'];
  if (!Array.isArray(replies)) return {};
  const oldestFirst = replies.toSorted((left: unknown, right: unknown) => compareText(readString(left, 'createdDateTime') ?? '', readString(right, 'createdDateTime') ?? ''));
  return { messages: [messageOf(raw, id), ...oldestFirst.flatMap(replyOf)] };
};

export const parseChannelPost = (raw: unknown): ChannelPost | undefined => {
  const id = readString(raw, 'id');
  if (!isRecord(raw) || id === undefined || !isRootPost(raw)) return undefined;
  return {
    ...messagesOf(raw, id),
    id,
    subject: readString(raw, 'subject') ?? '',
    author: authorOf(raw),
    created: readString(raw, 'createdDateTime') ?? '',
    lastModified: readString(raw, 'lastModifiedDateTime') ?? '',
    deleted: typeof raw['deletedDateTime'] === 'string',
    webUrl: readString(raw, 'webUrl') ?? '',
    preview: previewOf(raw['body']),
  };
};

// The messages of each post, each told as yours or not by the id of the signed-in user.
export const withOwner = (posts: ReadonlyArray<ChannelPost>, ownId: string): ReadonlyArray<ChannelPost> =>
  posts.map((post) => (post.messages === undefined ? post : { ...post, messages: post.messages.map((message) => ({ ...message, mine: message.writerId === ownId })) }));

// A post as a note with only its newest replies shows it: the older ones are neither in its front matter
// nor in a row, since the note does not hold them. `older` counts them, as far as the read knows.
export const withNewestReplies = (post: ChannelPost, newest: number): { readonly post: ChannelPost; readonly older: number } => {
  if (post.messages === undefined) return { post, older: 0 };
  const replies = post.messages.slice(1);
  const older = Math.max(replies.length - newest, 0);
  return { post: { ...post, messages: [...post.messages.slice(0, 1), ...replies.slice(older)] }, older };
};

// A post with a subject is found by it; most have none, and are found by what they open with.
export const postTitle = (post: ChannelPost): string => {
  if (post.subject.length > 0) return post.subject;
  return post.preview.length > 0 ? post.preview : `post ${post.id}`;
};

const listOf = (value: unknown): ReadonlyArray<unknown> => (isRecord(value) && Array.isArray(value['value']) ? value['value'] : []);

export const parsePostsDelta = (raw: unknown): PostsDeltaPage => {
  const posts = listOf(raw).flatMap((entry) => {
    const post = parseChannelPost(entry);
    return post === undefined ? [] : [post];
  });
  const nextLink = canonicalCursor(readString(raw, '@odata.nextLink'));
  const deltaLink = canonicalCursor(readString(raw, '@odata.deltaLink'));
  return { posts, ...(nextLink === undefined ? {} : { nextLink }), ...(deltaLink === undefined ? {} : { deltaLink }) };
};
