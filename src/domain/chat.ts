import { freeSegment, holdsIgnoringCase, safeSegment } from './kb-path.ts';
import { firstText } from './utilities/first-text.ts';

// Two people, a group, or the chat of a meeting. Teams keeps all three in one list.
export type ChatKind = 'oneOnOne' | 'group' | 'meeting';

// One chat of the signed-in person, as `list-teams-chats-with-messages` lists it. `members` are the
// others in it, by name or mail address, and `nameless` the ids of those who have neither.
// `lastMessageAt` is what a later run compares against: a chat whose last message did not move has
// nothing new to read.
export type Chat = {
  readonly id: string;
  readonly kind: ChatKind;
  readonly topic: string;
  readonly members: ReadonlyArray<string>;
  readonly nameless?: ReadonlyArray<string>;
  readonly lastMessageAt: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const readString = (value: unknown, key: string): string | undefined => {
  if (!isRecord(value)) return undefined;
  const found = value[key];
  return typeof found === 'string' ? found : undefined;
};

// The id is the one field that says what a chat is in a form Microsoft documents: a chat between two
// people ends `@unq.gbl.spaces`, and the chat of a meeting opens `19:meeting_`.
const kindOf = (id: string): ChatKind => {
  if (id.endsWith('@unq.gbl.spaces')) return 'oneOnOne';
  return id.startsWith('19:meeting_') ? 'meeting' : 'group';
};

const PERSON = '8:orgid:';

// One entry can carry two ids, and either can be the one of the person.
const idsOf = (member: unknown): ReadonlyArray<string | undefined> => [readString(member, 'objectId'), readString(member, 'mri')?.replace(PERSON, '')];

// The signed-in person is a member of every chat, and a chat named after them names nothing. A member
// from another organisation can come with an id and nothing else. An id is no name for a chat, so it is kept apart.
const othersOf = (raw: unknown, ownId: string | undefined): Pick<Chat, 'members' | 'nameless'> => {
  const others = (Array.isArray(raw) ? raw : [])
    .map((member: unknown) => ({ ids: idsOf(member), name: firstText(readString(member, 'displayName'), readString(member, 'email')) }))
    .filter(({ ids }) => ownId === undefined || !ids.some((id) => id?.toLowerCase() === ownId.toLowerCase()))
    .map(({ ids, name }) => ({ id: firstText(...ids), name }));
  const nameless = others.flatMap(({ id, name }) => (name === '' && id !== '' ? [id] : []));
  return { members: others.flatMap(({ name }) => (name === '' ? [] : [name])), ...(nameless.length === 0 ? {} : { nameless }) };
};

// Everybody else in a chat, as its notes list them.
export const chatMembers = (chat: Chat): ReadonlyArray<string> => [...chat.members, ...(chat.nameless ?? [])];

export const parseChat = (raw: unknown, ownId: string | undefined): Chat | undefined => {
  const id = readString(raw, 'id');
  if (!isRecord(raw) || id === undefined) return undefined;
  return {
    id,
    kind: kindOf(id),
    topic: readString(raw, 'title') ?? '',
    ...othersOf(raw['members'], ownId),
    lastMessageAt: readString(raw['lastMessage'], 'composeTime') ?? '',
  };
};

// How many members name a chat before the rest are counted.
const NAMED_MEMBERS = 4;

// A chat with a topic is found by it, and a meeting's chat carries the meeting's title as its topic.
// Without one, Teams itself shows the chat under the names of the others in it.
export const chatName = (chat: Chat): string => {
  if (chat.topic.length > 0) return chat.topic;
  if (chat.members.length === 0) return 'Unnamed chat';
  const named = chat.members.slice(0, NAMED_MEMBERS).join(', ');
  const more = chat.members.length - NAMED_MEMBERS;
  return more > 0 ? `${named} and ${more} more` : named;
};

// The folder a chat is first filed in, which it keeps: a name another chat's folder holds takes a
// suffix cut from its own id, so two chats with one person, or two meetings of one title, stay apart.
export const chatFolderName = (chat: Chat, taken: ReadonlyArray<string>): string =>
  freeSegment(safeSegment(chatName(chat)), chat.id, (candidate) => holdsIgnoringCase(taken, candidate));
