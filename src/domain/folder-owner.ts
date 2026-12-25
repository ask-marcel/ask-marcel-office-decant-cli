import { CATEGORY_FOLDER } from './kb-category.ts';
import { disambiguateSegment, idHash, safeRelPath } from './kb-path.ts';
import { recordedId, restartOf } from './source-states.ts';
import type { SourceKind } from './sync-state.ts';
import { sourceKey } from './sync-state.ts';
import { parseJson } from './utilities/parse-json.ts';

// Which source a folder of the copy is of, by its record and, when the record does not say it any more, by its notes.

export type NamedSource = { readonly kind: SourceKind; readonly id: string; readonly name: string };

// The id of the source that a state names, whole or cut off after its first lines. Nothing when it names none.
export const namedIn = (folder: string, state: string): string | undefined => {
  const restart = restartOf(folder, state);
  return restart === undefined ? recordedId(state) : sourceKey(restart.source);
};

export type FiledKind = 'group' | 'todo' | 'team' | 'lists' | 'plan' | 'notebook';

// `suffixed` is the one of a source whose name another one has: cut from its id, so it is the same in each run.
export type Folders = { readonly plain: string; readonly suffixed: string };

export const foldersOf = ({ kind, id, name }: NamedSource & { readonly kind: FiledKind }): Folders => {
  const inKind = (segment: string): string => safeRelPath([CATEGORY_FOLDER[kind], segment]);
  return { plain: inKind(name), suffixed: inKind(disambiguateSegment(name, idHash(id))) };
};

// What is added to a source whose folder was looked up. Absent, its name says the folder.
export type Filed = { readonly folder?: string };

const FENCE = '---';

const fieldOf = (note: string, key: string): string | undefined => {
  const [first, ...lines] = note.split(/\r?\n/);
  if (first !== FENCE) return undefined;
  const line = lines.slice(0, Math.max(0, lines.indexOf(FENCE))).find((one) => one.startsWith(`${key}: `));
  const value = line?.slice(key.length + 2);
  if (value?.startsWith('"') !== true) return value;
  const read = parseJson(value);
  return read.ok && typeof read.value === 'string' ? read.value : undefined;
};

const GUID_BYTES = 16;
const ORDER = [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15];
const DASH_BEFORE = new Set([4, 6, 8, 10]);

const guidAt = (bytes: Uint8Array, start: number): string =>
  ORDER.map((from, at) => `${DASH_BEFORE.has(at) ? '-' : ''}${(bytes[start + from] ?? 0).toString(16).padStart(2, '0')}`).join('');

// The id of a library holds the site and the web that it is in, as the last two parts of the id of a site do.
const siteOfDrive = (drive: string): string | undefined => {
  const bytes = drive.startsWith('b!') ? Buffer.from(drive.slice(2), 'base64url') : new Uint8Array();
  return bytes.length < GUID_BYTES * 2 ? undefined : `${guidAt(bytes, 0)},${guidAt(bytes, GUID_BYTES)}`;
};

const GROUP_THREAD = /^conversation ([^|]+)\|/;

const ID_IN_NOTE: Readonly<Partial<Record<SourceKind, (note: string) => string | undefined>>> = {
  site: (note) => siteOfDrive(fieldOf(note, 'drive_id') ?? ''),
  group: (note) => GROUP_THREAD.exec(fieldOf(note, 'source') ?? '')?.[1],
  todo: (note) => fieldOf(note, 'list_id'),
  team: (note) => fieldOf(note, 'team_id'),
  notebook: (note) => fieldOf(note, 'notebook_id'),
  lists: (note) => fieldOf(note, 'site_id'),
  plan: (note) => fieldOf(note, 'plan_id'),
};

const HEX = '[0-9a-f]';
const GUID = `${HEX}{8}-${HEX}{4}-${HEX}{4}-${HEX}{4}-${HEX}{12}`;
const SITE_AND_WEB = new RegExp(`${GUID},${GUID}$`);

// The part of the id of a source that its notes say. Nothing for a site whose id has another form.
const idInNotes = ({ kind, id }: Pick<NamedSource, 'kind' | 'id'>): string | undefined => (kind === 'site' ? SITE_AND_WEB.exec(id.toLowerCase())?.[0] : id);

// The id that a note says of its source.
export const idOfNote = (kind: SourceKind, note: string): string | undefined => ID_IN_NOTE[kind]?.(note);

// Whether a note is of this source. Nothing when the note does not say it.
export const isNoteOf = (source: Pick<NamedSource, 'kind' | 'id'>, note: string): boolean | undefined => {
  const [said, own] = [idOfNote(source.kind, note), idInNotes(source)];
  return said === undefined || own === undefined ? undefined : said === own;
};

// The folder of a source of a kind that has one folder for each name.
export type OneFolderKind = 'group' | 'todo' | 'team' | 'lists' | 'plan';

export const rootOf = (kind: OneFolderKind, name: string): string => safeRelPath([CATEGORY_FOLDER[kind], name]);
