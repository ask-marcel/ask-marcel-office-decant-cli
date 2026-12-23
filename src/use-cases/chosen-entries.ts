import { CALENDAR_ID, CALENDAR_NAME } from '../domain/calendar-state.ts';
import { CHATS_SOURCE } from '../domain/chat-state.ts';
import { isResting, siteOf } from '../domain/chosen-sources.ts';
import type { Asked, ChosenSource, Part } from '../domain/chosen-sources.ts';
import { MAILBOX_ID, MAILBOX_NAME } from '../domain/mail-state.ts';
import { PEOPLE_ID, PEOPLE_NAME } from '../domain/people-state.ts';
import { isSiteListPart } from '../domain/site-list-part.ts';
import type { SourceKind } from '../domain/sync-state.ts';
import { idsOf } from './run-items.ts';
import type { RunSyncInput, Sources, WholeKind } from './run-sync.ts';

// How what a person chose is written down, and read back as what a run asks for.

// The sources that stand alone, in the order a run takes them.
export const STANDING_KINDS: ReadonlyArray<SourceKind> = ['mailbox', 'calendar', 'people', 'chats'];

// The kinds whose list was refused while the picker was drawn, whole or for some groups or sites.
export type Short = { readonly kind: WholeKind; readonly of?: ReadonlyArray<Part> };

// The sources of a choice as they are written down, in the order the run takes them.
export const entriesOf = (chosen: Sources, input: RunSyncInput): ReadonlyArray<ChosenSource> => [
  ...chosen.sites.map((site): ChosenSource => ({ kind: 'site', ...siteOf(site), ...(input.driveIds.length === 0 ? {} : { wanted: input.driveIds }) })),
  ...chosen.groups.map((group): ChosenSource => ({ kind: 'group', id: group.id, name: group.name })),
  ...chosen.todoLists.map((list): ChosenSource => ({ kind: 'todo', id: list.id, name: list.name })),
  ...chosen.teams.map((team): ChosenSource => ({ kind: 'team', id: team.id, name: team.name })),
  ...chosen.notebooks.map((notebook): ChosenSource => ({ kind: 'notebook', id: notebook.id, name: notebook.name, webUrl: notebook.webUrl, site: notebook.site })),
  ...chosen.lists.map((site): ChosenSource => ({ kind: 'lists', ...siteOf(site) })),
  ...chosen.plans.map((plan): ChosenSource => ({ kind: 'plan', id: plan.id, name: plan.title, groupId: plan.groupId })),
  ...STANDING_KINDS.filter((kind) => chosen.standing.includes(kind)).map((kind) => standingEntry(kind, input)),
];

const STANDING_NAMES: Readonly<Partial<Record<SourceKind, { readonly id: string; readonly name: string }>>> = {
  mailbox: { id: MAILBOX_ID, name: MAILBOX_NAME },
  calendar: { id: CALENDAR_ID, name: CALENDAR_NAME },
  people: { id: PEOPLE_ID, name: PEOPLE_NAME },
};

// One chat named by itself is an entry of its own: another one named later does not take its place.
const standingEntry = (kind: SourceKind, input: RunSyncInput): ChosenSource => {
  if (kind !== 'chats') return { kind, id: kind, name: kind, ...STANDING_NAMES[kind] };
  const one = input.chats !== true && input.chat !== undefined;
  const follow = { ...(input.chats === true ? { all: true as const } : {}), ...(input.chat === undefined ? {} : { chat: input.chat }) };
  return { kind, id: one ? `${CHATS_SOURCE.id}#${input.chat ?? ''}` : CHATS_SOURCE.id, name: one ? `${CHATS_SOURCE.name} (${input.chat ?? ''})` : CHATS_SOURCE.name, follow };
};

// How a kind taken whole is named until its list has answered.
export const EVERY: Readonly<Record<WholeKind, string>> = {
  site: 'every site',
  loop: 'every Loop workspace',
  team: 'every team',
  group: 'every group inbox',
  todo: 'every To Do list',
  notebook: 'every notebook',
  lists: 'the lists of every site',
  plan: 'every plan',
};

// One entry for each kind. A kind whose whole list was refused lacks everything, whatever else it lacks.
export const mergedShort = (short: ReadonlyArray<Short>): ReadonlyArray<Short> =>
  [...new Set(short.map(({ kind }) => kind))].map((kind) => {
    const parts = short.filter((one) => one.kind === kind).map(({ of }) => of);
    return parts.includes(undefined) ? { kind } : { kind, of: parts.flatMap((of) => of ?? []) };
  });

export const sourceKindOf = (kind: WholeKind): SourceKind => (kind === 'loop' ? 'site' : kind);

export const askedOfShort = ({ kind, of }: Short): Asked => ({ kind: sourceKindOf(kind), name: EVERY[kind], ask: { every: [kind] }, ...(of === undefined ? {} : { of }) });

// The input of a run without the sources it names, so one list is asked for by itself.
export const NAMES_NOTHING = {
  ...{ siteId: undefined, siteUrl: undefined, groupId: undefined, todoListId: undefined, teamId: undefined, notebookId: undefined },
  ...{ listsSite: undefined, planId: undefined, onedrive: undefined, every: undefined, driveIds: [] },
};

// When only some groups or sites still owe their list, only what is theirs is new.
export const ofThese = (sources: Sources, of: ReadonlyArray<Part> | undefined): Sources => {
  if (of === undefined || of.some(isSiteListPart)) return sources;
  const owed = new Set(idsOf(of));
  return {
    ...sources,
    plans: sources.plans.filter((plan) => owed.has(plan.groupId)),
    notebooks: sources.notebooks.filter((notebook) => notebook.site !== undefined && owed.has(notebook.site.id)),
  };
};

export const isAtRest = (asked: Asked, today: string): boolean => isResting(asked, today) || (asked.of !== undefined && asked.of.every((part) => isResting(part, today)));
