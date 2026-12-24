import type { SitesLeftOut } from '../domain/site-list-part.ts';
import { placeNames } from '../domain/shared-site.ts';
import type { SourceKind } from '../domain/sync-state.ts';
import type { PickerRow, StandingRows } from '../domain/picker.ts';
import type { AddressKind } from '../domain/address-kind.ts';
import { kindOf } from '../domain/address-kind.ts';
import { CATEGORY_FOLDER } from '../domain/kb-category.ts';
import { PEOPLE_COMMAND } from '../domain/people-state.ts';
import { REACH_SHAPE } from '../domain/sync-window.ts';
import type { RunSummary } from '../domain/run-summary.ts';
import type { PeopleNotTaken } from '../domain/update-scope.ts';

const files = (count: number): string => (count === 1 ? '1 file' : `${count} files`);

const mark = (row: PickerRow): string => (row.synced === undefined ? 'new' : `synced ${row.synced.lastRun.slice(0, 10)}, ${files(row.synced.fileCount)}`);

const hint = (row: PickerRow): string => (row.hint === undefined ? '' : `  [${row.hint}]`);

const line = (row: PickerRow, index: number): string => `${String(index + 1).padStart(3)}) ${row.name}${hint(row)}  (${mark(row)})`;

// The heading and the folder a choice lands in are the same word, taken from the same table, so the
// picker cannot promise one shelf and the vault deliver another.
const headingOf = (kind: AddressKind): string => `${CATEGORY_FOLDER[kind]}:`;

// A heading is opened whenever the kind changes, so a kind nobody has never gets an empty one. The
// rows arrive already ordered by kind (`orderByKind`, applied where the picker and the choice share
// one array), which is what keeps this to a single pass and the numbering to a single run.
const headed = (rows: ReadonlyArray<PickerRow>): ReadonlyArray<string> => {
  const lines: string[] = [];
  let open: AddressKind | undefined;
  for (const [index, row] of rows.entries()) {
    const kind = kindOf(row);
    if (kind !== open) {
      if (open !== undefined) lines.push('');
      lines.push(headingOf(kind));
      open = kind;
    }
    lines.push(line(row, index));
  }
  return lines;
};

export const renderSitePicker = (rows: ReadonlyArray<PickerRow>, standing: StandingRows): string =>
  [
    'Sources you can read:',
    '',
    ...headed(rows),
    '',
    `  m) My mailbox  (${mark(standing.mailbox)})`,
    `  c) My calendar  (${mark(standing.calendar)})`,
    `  p) People, everyone in your Teams  (${mark(standing.people)})`,
    `  h) Teams chats  (${mark(standing.chats)})`,
    '',
    'Choose one or more numbers (1,3), m for your mailbox, c for your calendar, p for the people, h for your Teams chats,',
    'all for every source above, m, c and h included but not p, or paste a site address.',
    'p asks Microsoft 365 for each person one by one, which takes long in a large company. u and later updates do not do it again.',
    'Taking more than one site takes every library in each, without asking.',
    'u = refresh everything already synced, q = quit.',
  ].join('\n');

export const renderLibraryPicker = (rows: ReadonlyArray<PickerRow>): string =>
  ['Libraries in this site:', '', ...rows.map(line), '', 'Choose one or more numbers (1,3), or all.'].join('\n');

// A team's channels are chosen the way a site's libraries are: one question, once, for one team.
export const renderChannelPicker = (rows: ReadonlyArray<PickerRow>): string =>
  ['Channels in this team:', '', ...rows.map(line), '', 'Choose one or more numbers (1,3), or all.'].join('\n');

export const renderSummary = (name: string, summary: RunSummary, dryRun: boolean): string =>
  dryRun
    ? `${name}: ${summary.queued} to do (nothing written, this was a dry run).`
    : `${name}: ${summary.converted} converted, ${summary.moved} moved, ${summary.archived} archived, ${summary.skipped} skipped, ${summary.failed} failed.`;

// Said in place of a source's counts when it failed and the run went on to the next, in the words the
// report files it under, so the line on screen and the line in the file can be matched.
export const renderSourceFailed = (name: string, step: string, message: string): string => `${name}: failed at ${step}: ${message}`;

// Said one time, so it names the way back to a directory that is refreshed.
export const renderPeopleByOrder = (): string =>
  [
    'People: update no longer refreshes the people directory, because it costs one call for each person in each run.',
    `Its pages stay as they are, with their links. To refresh it, run ${PEOPLE_COMMAND}.`,
  ].join('\n');

const NOT_TAKEN: Readonly<Record<PeopleNotTaken, string>> = {
  'left-out': 'People: not refreshed, because --only or --skip leaves the people directory out. To refresh it',
  'none-yet': 'People: not refreshed, because there is no people directory yet and an update makes none. To make it',
};

export const renderPeopleNotTaken = (why: PeopleNotTaken): string => `${NOT_TAKEN[why]}, run ${PEOPLE_COMMAND}.`;

// A fixed start, so a caller finds the line. Each update goes on with what is named here.
export const renderNotComplete = (names: ReadonlyArray<string>): string => `the first copy is not complete: ${names.join(', ')}`;

// The names of these sites do not come with the answer. Most of them are deleted sites.
export const renderSitesNotFound = (count: number): string => {
  const sites = count === 1 ? '1 site' : `${count} sites`;
  return `Microsoft 365 named ${sites} that it then did not find (HTTP 404), without the name. If you miss a site, give its address: ask-marcel-office-sync --site-url <address>`;
};

// Enough to find a name in: years of old links can be hundreds.
const PLACES_SHOWN = 20;

const PLACES_REFUSED = 'Microsoft 365 refused these places, so they can be missing from the list of sites';
const BY_ADDRESS = 'To copy a site that you can open, give its address: ask-marcel-office-sync --site-url <address>';

export const renderSitesLeftOut = ({ places, archived }: SitesLeftOut): string => {
  const names = placeNames(places);
  const more = names.length > PLACES_SHOWN ? `, and ${names.length - PLACES_SHOWN} more` : '';
  const refused = `${PLACES_REFUSED}: ${names.slice(0, PLACES_SHOWN).join(', ')}${more}. ${BY_ADDRESS}`;
  const sites = archived === 1 ? '1 site that is' : `${archived} sites that are`;
  const closed = `The list of sites does not have ${sites} locked or archived.`;
  return [...(places.length > 0 ? [refused] : []), ...(archived > 0 ? [closed] : [])].join('\n');
};

const LISTS: Readonly<Partial<Record<SourceKind, string>>> = {
  site: 'sites',
  lists: 'sites',
  group: 'group inboxes',
  todo: 'To Do lists',
  team: 'teams',
  notebook: 'notebooks',
  plan: 'plans',
};

// An answer with numbers takes what is shown; `all` also takes what the list lacks, when it can be read.
export const renderListsRefused = (kinds: ReadonlyArray<SourceKind>): string =>
  [
    `Microsoft did not give the list of ${[...new Set(kinds.map((kind) => LISTS[kind] ?? kind))].join(', ')}, so the choice above lacks some of them.`,
    'Start again later to see them, or answer all: the next update then brings what is missing.',
  ].join('\n');

// Printed once at the end of a run that left something behind, so the report is found without being
// gone looking for. A run that left nothing behind prints nothing: the per-source counts above
// already said so, and a line pointing at an empty report wastes the last thing on screen.
export const renderReportPointer = (left: { readonly skipped: number; readonly failed: number }, path: string): string =>
  `${left.failed} could not be read, ${left.skipped} left out. See ${path}`;

// Asked once, by the first run that has work to do, and kept for every run after it: the text says
// what the day leaves out and how to move it, since nothing will ask again.
export const renderSinceQuestion = (): string =>
  [
    '',
    'How far back should ask-marcel-office-sync reach? From this day on it syncs mail, group inboxes, Teams posts,',
    'Teams chats, the calendar, library files and OneNote pages; To Do, Planner, lists and people',
    'always come whole.',
    'The answer is kept for every later run; run with --since <day|all> or --since-days <n> to change it.',
  ].join('\n');

export const renderSinceRefused = (answer: string): string => `Not a reach: ${answer}. Answer with ${REACH_SHAPE}.`;

export const renderStillFresh = (minutesAgo: number, maxAgeMinutes: number): string =>
  `The last update started ${minutesAgo} min ago, within --max-age ${maxAgeMinutes}: nothing to do.`;

// How long one source took: a program finds the line by its start, and the name is last because it can
// hold spaces.
export const renderSourceSeconds = (seconds: number, kind: string, name: string | undefined): string =>
  ['seconds:', seconds.toFixed(1), kind, ...(name === undefined ? [] : [name])].join(' ');

// What a log needs to say where the time of a run went: the moment of each start, wait and stop, with the
// kind of the source and nothing it holds.
export const renderSourceStart = (at: string, kind: string): string => `start: ${at} ${kind}`;

export const renderSourceWait = (at: string, kind: string | undefined, ms: number): string =>
  `wait: ${at} ${kind ?? 'sources'} ${Math.round(ms / 1000)} s, Microsoft is busy or does not answer`;

export const renderWaitRefused = (at: string, kind: string | undefined, ms: number): string =>
  `busy: ${at} ${kind ?? 'sources'}, Microsoft asks for a wait of ${Math.round(ms / 1000)} s, too long for this run`;

// How much is done as the progress bar counts it: the source can count more than one kind of thing in turn.
export const renderSourceAlive = (at: string, kind: string, done: number, total: number): string => ['still:', at, kind, ...(total === 0 ? [] : [`${done}/${total}`])].join(' ');

export const renderSourceStop = (at: string, kind: string): string => `stop: ${at} ${kind}, Microsoft was busy or silent for too long`;

// A fixed start, so a caller finds the line among the summaries that also go to stdout.
export const renderChangeFile = (path: string): string => `changes: ${path}`;

export const renderProblemFile = (path: string): string => `problems: ${path}`;
