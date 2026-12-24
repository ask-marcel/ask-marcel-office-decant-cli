import { CHATS_FOLDER, CHATS_SOURCE } from './chat-state.ts';

// Version 0.3.0 did not move the paths of the chats when the knowledge base came to another folder,
// and still wrote the name of the new folder over them. Such a state no longer says where its paths
// start, and can hold paths of several folders. The place of a chat in the knowledge base says it:
// what comes before `/Chats/<folder of the chat>/` is the old folder, whatever its name.

type Json = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === 'string';

// The entries of a map that are records: a state that was changed by hand can hold anything.
const recordsIn = (map: unknown): ReadonlyArray<Json> => Object.values(isRecord(map) ? map : {}).filter(isRecord);

// The entries of a map, each one that is a record changed, and the rest as they are.
const eachRecord = (map: unknown, change: (entry: Json) => Json): unknown =>
  isRecord(map) ? Object.fromEntries(Object.entries(map).map(([key, entry]) => [key, isRecord(entry) ? change(entry) : entry])) : map;

// The folders this state was in, each read from the note of a day, `<root>/Chats/<folder>/<day>.md`: a
// file under a day can hold the same words again, as one of a shared zip of another copy does.
type Places = { readonly kbRoot: string; readonly roots: ReadonlyArray<string>; readonly folders: ReadonlyArray<unknown> };

// Where the last place of one of these chats starts in a path, below zero when there is none.
const placeIn = (path: string, folders: ReadonlyArray<unknown>): number => Math.max(...folders.map((folder) => path.lastIndexOf(`/${CHATS_FOLDER}/${String(folder)}/`)));

const placed = (path: unknown, { kbRoot, roots, folders }: Places): unknown => {
  if (!isText(path)) return path;
  const root = [kbRoot, ...roots].find((one) => path.startsWith(`${one}/${CHATS_FOLDER}/`));
  const at = root?.length ?? placeIn(path, folders);
  return at < 0 ? path : `${kbRoot}${path.slice(at)}`;
};

const allPlaced = (paths: unknown, places: Places): unknown => (Array.isArray(paths) ? paths.map((path) => placed(path, places)) : paths);

const rootsOf = (chat: Json): ReadonlyArray<string> =>
  recordsIn(chat['days'])
    .map((day) => day['file'])
    .filter(isText)
    .map((file) => ({ file, at: placeIn(file, [chat['folder']]) }))
    .filter(({ at }) => at >= 0)
    .map(({ file, at }) => file.slice(0, at));

const chatIn = (chat: Json, all: Places): Json => {
  const places = { ...all, folders: [chat['folder']] };
  return {
    ...chat,
    days: eachRecord(chat['days'], (day) => ({ ...day, file: placed(day['file'], places), held: allPlaced(day['held'], places) })),
  };
};

// The state of the chats with each path it records in this knowledge base. Any other state as it is. A
// field that the state does not hold stays without a value, and is not saved.
export const chatPathsIn = (state: unknown, kbRoot: string): unknown => {
  if (!isRecord(state) || !isRecord(state['source']) || state['source']['kind'] !== CHATS_SOURCE.kind) return state;
  const chats = recordsIn(state['chats']);
  const places: Places = { kbRoot, roots: [...new Set(chats.flatMap(rootsOf))], folders: chats.map((chat) => chat['folder']) };
  return { ...state, chats: eachRecord(state['chats'], (chat) => chatIn(chat, places)), pruneOwed: allPlaced(state['pruneOwed'], places) };
};
