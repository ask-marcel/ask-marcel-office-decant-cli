import { PICTURES_BROUGHT } from './brought-pictures.ts';
import { emptyCalendarState, serializeCalendarState } from './calendar-state.ts';
import { emptyChatsState, serializeChatsState } from './chat-state.ts';
import { emptyGroupState, serializeGroupState } from './group-state.ts';
import { CATEGORY_FOLDER } from './kb-category.ts';
import { emptyListsState, serializeListsState } from './lists-state.ts';
import { MAILBOX_ID, emptyMailboxState, serializeMailboxState } from './mail-state.ts';
import { emptyNotebookState, serializeNotebookState } from './notebook-state.ts';
import type { Notebook } from './onenote.ts';
import { emptyPeopleState, serializePeopleState } from './people-state.ts';
import { emptyPlanState, serializePlanState } from './plan-state.ts';
import type { Plan } from './planner.ts';
import { emptySiteState, serializeSiteState } from './site-state.ts';
import { NEVER_RUN, parseSyncedSource, sourceKey } from './sync-state.ts';
import type { SourceKind } from './sync-state.ts';
import { emptyTeamState, serializeTeamState } from './team-state.ts';
import { emptyTodoState, serializeTodoState } from './todo-state.ts';
import { parseJson } from './utilities/parse-json.ts';

// The state of every kind of source, known by the folder that holds it: what is whole, what a damaged one still
// says, and the state that a source starts from when its record is lost.

const STANDING_KIND: Readonly<Record<string, SourceKind>> = { Mailbox: 'mailbox', Calendar: 'calendar', Chats: 'chats', People: 'people' };

const isKindFolder = (kind: string): kind is SourceKind => kind !== 'loop' && kind !== 'onedrive';

const CATEGORY_KIND: ReadonlyMap<string, SourceKind> = new Map(
  Object.entries(CATEGORY_FOLDER).map(([kind, folder]): readonly [string, SourceKind] => [folder, isKindFolder(kind) ? kind : 'site'])
);

// The kind of the source in a folder of the copy, by its path inside the copy: `Mailbox`, or `Teams/Leads`.
export const kindOfFolder = (folder: string): SourceKind | undefined => {
  const [category = '', name] = folder.split('/');
  return name === undefined ? STANDING_KIND[category] : CATEGORY_KIND.get(category);
};

// The folders that hold one folder for each source.
export const isCategoryFolder = (folder: string): boolean => CATEGORY_KIND.has(folder);

// The id of the source that this is the whole record of, as the runs name it. Nothing for a damaged one. One of another
// version is whole: nothing is lost in it.
export const recordedId = (text: string): string | undefined => {
  const raw = parseJson(text);
  const source = raw.ok ? parseSyncedSource(raw.value) : raw;
  return source.ok ? sourceKey(source.value) : undefined;
};

// When a run last saved this record, and nothing for one that no run has saved. A source that starts again has such a one.
export const savedAt = (text: string): string | undefined => {
  const raw = parseJson(text);
  const source = raw.ok ? parseSyncedSource(raw.value) : raw;
  return source.ok && !['', NEVER_RUN].includes(source.value.lastRun) ? source.value.lastRun : undefined;
};

const LINE = '\n';
const ENDS: Readonly<Record<string, string>> = { '{': '  }', '[': '  ]' };

// One field of a state that can be cut off further down. The states are written with one field for each line, two
// spaces in, and what names the source comes first.
const fieldText = (text: string, key: string): string => {
  const lines = text.split(LINE);
  const start = lines.findIndex((line) => line.startsWith(`  "${key}": `));
  if (start < 0) return '';
  const first = (lines[start] ?? '').slice(`  "${key}": `.length);
  const closing = ENDS[first];
  const end = closing === undefined ? start : lines.findIndex((line, at) => at > start && line.startsWith(closing));
  return [first, ...lines.slice(start + 1, end + 1)].join(LINE).replace(/,$/, '');
};

const fieldOf = (text: string, key: string): unknown => {
  const raw = parseJson(fieldText(text, key));
  return raw.ok ? raw.value : undefined;
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (raw: Readonly<Record<string, unknown>>, key: string): string => (typeof raw[key] === 'string' ? raw[key] : '');
const isNamed = (raw: unknown): raw is Readonly<Record<string, unknown>> & { readonly id: string; readonly name: string } =>
  isRecord(raw) && textOf(raw, 'id') !== '' && typeof raw['name'] === 'string';

export type LostSource = { readonly kind: SourceKind; readonly id: string; readonly name: string; readonly webUrl?: string };

// The state that the source starts from again. `drives` or `channels` of a site or a team are not in it.
export type Restart = { readonly source: LostSource; readonly state: string };

const planOf = (text: string): Plan | undefined => {
  const raw = fieldOf(text, 'plan');
  return isRecord(raw) && textOf(raw, 'id') !== '' && textOf(raw, 'groupId') !== ''
    ? { id: textOf(raw, 'id'), title: textOf(raw, 'title'), groupId: textOf(raw, 'groupId') }
    : undefined;
};

const notebookOf = (text: string): Notebook | undefined => {
  const raw = fieldOf(text, 'notebook');
  if (!isNamed(raw)) return undefined;
  const site = raw['site'];
  return { id: raw.id, name: raw.name, webUrl: textOf(raw, 'webUrl'), site: isNamed(site) ? { id: site.id, name: site.name } : undefined };
};

const followOf = (text: string): 'all' | ReadonlyArray<string> => {
  const raw = fieldOf(text, 'follow');
  const named = Array.isArray(raw) ? raw.filter((one): one is string => typeof one === 'string') : [];
  return raw === 'all' ? raw : named;
};

const STATE_OF: Readonly<Record<SourceKind, (text: string, source: LostSource) => string | undefined>> = {
  mailbox: () => serializeMailboxState({ ...emptyMailboxState(), ...PICTURES_BROUGHT }),
  calendar: () => serializeCalendarState(emptyCalendarState()),
  people: () => serializePeopleState(emptyPeopleState()),
  chats: (text) => {
    const follow = followOf(text);
    return follow.length === 0 ? undefined : serializeChatsState({ ...emptyChatsState(), ...PICTURES_BROUGHT, follow });
  },
  site: (_text, { id, name, webUrl = '' }) => serializeSiteState(emptySiteState({ id, name, webUrl })),
  team: (_text, { id, name }) => serializeTeamState(emptyTeamState(id, name)),
  group: (_text, { id, name }) => serializeGroupState({ ...emptyGroupState(id, name), ...PICTURES_BROUGHT }),
  todo: (_text, { id, name }) => serializeTodoState(emptyTodoState(id, name)),
  lists: (_text, { id, name }) => serializeListsState(emptyListsState(id, name)),
  plan: (text) => {
    const plan = planOf(text);
    return plan === undefined ? undefined : serializePlanState(emptyPlanState(plan));
  },
  notebook: (text) => {
    const notebook = notebookOf(text);
    return notebook === undefined ? undefined : serializeNotebookState(emptyNotebookState(notebook));
  },
};

const sourceIn = (kind: SourceKind, folder: string, text: string): LostSource | undefined => {
  if (STANDING_KIND[folder] !== undefined) return { kind, id: kind === 'mailbox' ? MAILBOX_ID : kind, name: folder };
  const raw = fieldOf(text, 'source');
  if (!isNamed(raw) || raw['kind'] !== kind) return undefined;
  return { kind, id: raw.id, name: raw.name, ...(typeof raw['webUrl'] === 'string' ? { webUrl: raw['webUrl'] } : {}) };
};

// Where a source starts again whose state is damaged. Nothing when the text does not say any more which source it is
// the record of, or which chats were followed.
export const restartOf = (folder: string, text: string): Restart | undefined => {
  const kind = kindOfFolder(folder);
  const source = kind === undefined ? undefined : sourceIn(kind, folder, text);
  const state = source === undefined ? undefined : STATE_OF[source.kind](text, source);
  return source === undefined || state === undefined ? undefined : { source, state };
};
