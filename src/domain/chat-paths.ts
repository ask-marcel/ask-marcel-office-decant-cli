import { CHATS_FOLDER, CHATS_SOURCE } from './chat-state.ts';

// Version 0.3.0 did not move the paths of the chats when the knowledge base came to another folder,
// and still wrote the name of the new folder over them. Such a state no longer says where its paths
// start, and can hold paths of several folders. The place of a chat in the knowledge base says it:
// what comes before `/Chats/<folder of the chat>/` is the old folder, whatever its name.

type Json = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

const placed = (path: unknown, folders: ReadonlyArray<string>, kbRoot: string): unknown => {
  if (typeof path !== 'string') return path;
  const at = Math.max(...folders.map((folder) => path.lastIndexOf(`/${CHATS_FOLDER}/${folder}/`)));
  return at > 0 ? `${kbRoot}${path.slice(at)}` : path;
};

const allPlaced = (paths: unknown, folders: ReadonlyArray<string>, kbRoot: string): unknown => (Array.isArray(paths) ? paths.map((path) => placed(path, folders, kbRoot)) : paths);

// The entries of a map, each one that is a record changed, and the rest as they are.
const eachRecord = (map: unknown, change: (entry: Json) => Json): unknown =>
  isRecord(map) ? Object.fromEntries(Object.entries(map).map(([key, entry]) => [key, isRecord(entry) ? change(entry) : entry])) : map;

const folderOf = (chat: unknown): ReadonlyArray<string> => (isRecord(chat) && typeof chat['folder'] === 'string' ? [chat['folder']] : []);

const withField = (record: Json, field: string, change: (value: unknown) => unknown): Json =>
  record[field] === undefined ? record : { ...record, [field]: change(record[field]) };

const chatIn = (chat: Json, kbRoot: string): Json => {
  const folders = folderOf(chat);
  const day = (record: Json): Json =>
    withField(
      withField(record, 'file', (path) => placed(path, folders, kbRoot)),
      'held',
      (paths) => allPlaced(paths, folders, kbRoot)
    );
  return withField(chat, 'days', (days) => eachRecord(days, day));
};

// The state of the chats with each path it records in this knowledge base. Any other state as it is.
export const chatPathsIn = (state: unknown, kbRoot: string): unknown => {
  if (!isRecord(state) || !isRecord(state['source']) || state['source']['kind'] !== CHATS_SOURCE.kind) return state;
  const folders = isRecord(state['chats']) ? Object.values(state['chats']).flatMap(folderOf) : [];
  return withField(
    withField(state, 'chats', (chats) => eachRecord(chats, (chat) => chatIn(chat, kbRoot))),
    'pruneOwed',
    (paths) => allPlaced(paths, folders, kbRoot)
  );
};
