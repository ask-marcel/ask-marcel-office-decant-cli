import type { SiteRef } from './site-state.ts';
import type { Notebook, NotebookSite } from './onenote.ts';
import type { Plan } from './planner.ts';
import type { Result } from './result.ts';
import { err, ok } from './result.ts';
import { isSourceKind, sourceKey, sourceLabel } from './sync-state.ts';
import type { SourceKind } from './sync-state.ts';
import { parseJson } from './utilities/parse-json.ts';

// What a person chose for the copy and the copy does not hold yet. A run writes it down before it reads
// anything, and an entry leaves only when its source is there: a run that Microsoft refused, or that was
// stopped, is finished by the updates after it. Nothing here is a wish for sources made later.
export const CHOSEN_FILE = '.chosen-sources.json';
const VERSION = 1;

type Named = { readonly id: string; readonly name: string };

// The days, three at most, on which Microsoft answered that the person has no access, and the last day it
// was asked.
export type Refusal = {
  readonly refused?: ReadonlyArray<string>;
  readonly asked?: string;
  // Why the last try brought nothing, in the words of the problem file.
  readonly reason?: string;
};

// A library of a site, a channel of a team, or a group or a site whose list is still to be read.
export type Part = Named & Refusal;

export type ChosenSource = Named &
  Refusal & {
    readonly kind: SourceKind;
    readonly webUrl?: string;
    // The day the person asked for it.
    readonly since?: string;
    // The site of a notebook, and the group of a plan.
    readonly site?: NotebookSite;
    readonly groupId?: string;
    // The libraries named on the command line, until the site has listed its own.
    readonly wanted?: ReadonlyArray<string>;
    // The libraries or channels chosen and not there yet. Absent while the source has not listed them.
    readonly parts?: ReadonlyArray<Part>;
    // Beside `parts`: more was chosen of the source, and its list is still to be read for that.
    readonly unlisted?: true;
    // The person was to say which libraries or channels to take, and has not answered yet.
    readonly open?: true;
    // Which chats to follow: every one, or the one named.
    readonly follow?: { readonly all?: true; readonly chat?: string };
  };

// A list still to be read: every source of a kind, or one source named by the person. `ask` is that part
// of the command line, and `of` the groups or sites whose own list is missing, when the others answered.
export type Asked = Refusal & {
  readonly kind: SourceKind;
  readonly name: string;
  readonly since?: string;
  readonly ask: Readonly<Record<string, string | boolean | ReadonlyArray<string>>>;
  readonly of?: ReadonlyArray<Part>;
  // The libraries of this site are still to be chosen by the person.
  readonly open?: true;
};

export type Chosen = { readonly sources: ReadonlyArray<ChosenSource>; readonly asked: ReadonlyArray<Asked> };

export const NOTHING_CHOSEN: Chosen = { sources: [], asked: [] };

export type ChosenError = { readonly kind: 'malformed'; readonly message: string };

const DAYS_OF_NO_ACCESS = 3;

// Refused on three different days: the person has no access, and only the owner of the source can change
// that. It is still asked for once a day, and never said again.
export const hasNoAccess = (entry: Refusal): boolean => (entry.refused ?? []).length >= DAYS_OF_NO_ACCESS;

export const isResting = (entry: Refusal, today: string): boolean => hasNoAccess(entry) && (entry.asked ?? '') >= today;

export const refusedOn = <T extends Refusal>(entry: T, today: string): T => ({
  ...entry,
  refused: hasNoAccess(entry) ? entry.refused : [...new Set([...(entry.refused ?? []), today])],
  asked: today,
});

// Said once, by the run whose refusal is the last of the three.
export const justLostAccess = (before: Refusal, after: Refusal): boolean => !hasNoAccess(before) && hasNoAccess(after);

const askKey = (asked: Pick<Asked, 'ask'>): string => JSON.stringify(asked.ask);

const mergedParts = (held: ChosenSource, added: ChosenSource): Pick<ChosenSource, 'parts'> => {
  if (added.parts === undefined) return held.parts === undefined ? {} : { parts: held.parts };
  const known = new Map((held.parts ?? []).map((part) => [part.id, part]));
  // One chosen again after it had no access is a new choice, with its days before it.
  const fresh = added.parts.map((part) => {
    const before = known.get(part.id);
    return before === undefined || hasNoAccess(before) ? part : before;
  });
  const others = (held.parts ?? []).filter((part) => !fresh.some((one) => one.id === part.id));
  return { parts: [...others, ...fresh] };
};

// What is chosen of a site or a team whose list is still to be read: all of it, the libraries named, or what
// the person has still to say. All of it leaves nothing to name or to ask.
type Wish = { readonly all: boolean; readonly wanted: ReadonlyArray<string>; readonly open: boolean };

const NO_WISH: Wish = { all: false, wanted: [], open: false };

export const owesItsList = (source: ChosenSource): boolean => source.parts === undefined || source.unlisted === true;

const wishOf = (source: ChosenSource): Wish => {
  if (!owesItsList(source)) return NO_WISH;
  const [wanted, open] = [source.wanted ?? [], source.open === true];
  return { all: wanted.length === 0 && !open, wanted, open };
};

const bothWishes = (one: Wish, other: Wish): Wish =>
  one.all || other.all ? { ...NO_WISH, all: true } : { all: false, wanted: [...new Set([...one.wanted, ...other.wanted])], open: one.open || other.open };

// The wish that is left once the list has answered another one.
const wishLeft = (held: Wish, answered: Wish): Wish =>
  answered.all ? NO_WISH : { all: held.all, wanted: held.wanted.filter((id) => !answered.wanted.includes(id)), open: held.open && !answered.open };

const withWish = (source: ChosenSource, { all, wanted, open }: Wish): ChosenSource => ({
  ...source,
  wanted: wanted.length === 0 ? undefined : wanted,
  open: open ? true : undefined,
  unlisted: source.parts !== undefined && (all || wanted.length > 0 || open) ? true : undefined,
});

// A source chosen again keeps the days it was refused on until it has no access, and what was chosen of it before.
export const withSource = (chosen: Chosen, source: ChosenSource): Chosen => {
  const key = sourceKey(source);
  const held = chosen.sources.find((one) => sourceKey(one) === key);
  if (held === undefined) return { ...chosen, sources: [...chosen.sources, source] };
  const { refused, asked, reason } = hasNoAccess(held) ? { refused: undefined, asked: undefined, reason: undefined } : held;
  const parts = mergedParts(held, source);
  const merged = withWish({ ...source, refused, asked, reason, since: held.since, ...parts }, bothWishes(wishOf(held), wishOf(source)));
  return { ...chosen, sources: chosen.sources.map((one) => (one === held ? merged : one)) };
};

// The list of a site or a team has answered `source`, and these are the parts it comes to. What was chosen of
// it at another time stays, with its own list to read.
export const withListed = (chosen: Chosen, source: ChosenSource, parts: ReadonlyArray<Part>): Chosen => {
  const key = sourceKey(source);
  const held = sourceOfKey(chosen, key) ?? source;
  const listed = { ...held, refused: undefined, asked: undefined, reason: undefined, ...mergedParts(held, { ...source, parts }) };
  const after = withWish(listed, wishLeft(wishOf(held), wishOf(source)));
  return sourceOfKey(chosen, key) === undefined ? { ...chosen, sources: [...chosen.sources, after] } : changedSource(chosen, key, () => after);
};

// Nothing is left to wait for of a source that has given all that was chosen of it.
export const isDone = (source: ChosenSource): boolean => source.parts?.length === 0 && !owesItsList(source);

export const withoutSource = (chosen: Chosen, key: string): Chosen => ({ ...chosen, sources: chosen.sources.filter((one) => sourceKey(one) !== key) });

export const changedSource = (chosen: Chosen, key: string, change: (source: ChosenSource) => ChosenSource): Chosen => ({
  ...chosen,
  sources: chosen.sources.map((one) => (sourceKey(one) === key ? change(one) : one)),
});

export const sourceOfKey = (chosen: Chosen, key: string): ChosenSource | undefined => chosen.sources.find((one) => sourceKey(one) === key);

export const askedLike = (chosen: Chosen, asked: Pick<Asked, 'ask'>): Asked | undefined => chosen.asked.find((one) => askKey(one) === askKey(asked));

// The same list asked for twice is one entry, as the later one says it.
export const withAsked = (chosen: Chosen, asked: Asked): Chosen =>
  askedLike(chosen, asked) === undefined
    ? { ...chosen, asked: [...chosen.asked, asked] }
    : { ...chosen, asked: chosen.asked.map((one) => (askKey(one) === askKey(asked) ? asked : one)) };

export const withoutAsked = (chosen: Chosen, asked: Pick<Asked, 'ask'>): Chosen => ({ ...chosen, asked: chosen.asked.filter((one) => askKey(one) !== askKey(asked)) });

// The people directory costs a call for each person each time, so no update asks for it by itself: it is never
// one that a later run owes.
export const withoutPeople = (chosen: Chosen): Chosen => ({ ...chosen, sources: chosen.sources.filter(({ kind }) => kind !== 'people') });

// Each entry carries the day it was asked for, given by the run that writes it down first.
export const datedOn = (chosen: Chosen, today: string): Chosen => ({
  sources: chosen.sources.map((source) => ({ ...source, since: source.since ?? today })),
  asked: chosen.asked.map((asked) => ({ ...asked, since: asked.since ?? today })),
});

export const partsMissing = (parts: ReadonlyArray<Part> | undefined): ReadonlyArray<Part> => (parts ?? []).filter((part) => !hasNoAccess(part));

const missingParts = (entry: { readonly parts?: ReadonlyArray<Part> }): ReadonlyArray<string> => [...new Set(partsMissing(entry.parts).map((part) => part.name))];

const namedWith = (name: string, parts: ReadonlyArray<string>): string => (parts.length === 0 ? name : `${name} (${parts.join(', ')})`);

// What the copy still misses of a source or of a list, in the words of the run. None when all it misses is
// what the person has no access to.
// No access to the list of a site or a team costs what is still to be listed, and not the parts known.
export const missesItsList = (source: ChosenSource): boolean => owesItsList(source) && !hasNoAccess(source);

export const partsMissingOf = (source: ChosenSource): ReadonlyArray<Part> => (hasNoAccess(source) && !owesItsList(source) ? [] : partsMissing(source.parts));

export const missingOfSource = (source: ChosenSource): ReadonlyArray<string> => {
  const parts = missingParts({ parts: partsMissingOf(source) });
  return missesItsList(source) || parts.length > 0 ? [namedWith(sourceLabel(source), parts)] : [];
};

export const missingOfAsked = (asked: Asked): ReadonlyArray<string> => {
  const parts = missingParts({ parts: asked.of });
  if (hasNoAccess(asked) || (asked.of !== undefined && parts.length === 0)) return [];
  return [namedWith(asked.name, parts)];
};

export const planOf = (source: ChosenSource): Plan => ({ id: source.id, title: source.name, groupId: source.groupId ?? '' });

export const notebookOf = (source: ChosenSource): Notebook => ({ id: source.id, name: source.name, webUrl: source.webUrl ?? '', site: source.site });

export const siteOf = (source: { readonly id: string; readonly name: string; readonly webUrl?: string }): SiteRef => ({
  id: source.id,
  name: source.name,
  webUrl: source.webUrl ?? '',
});

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const textAt = (raw: Record<string, unknown>, key: string): Readonly<Record<string, string>> => (typeof raw[key] === 'string' ? { [key]: raw[key] } : {});

const textsIn = (raw: unknown): ReadonlyArray<string> | undefined => (Array.isArray(raw) ? raw.filter((one) => typeof one === 'string') : undefined);

const refusalOf = (raw: Record<string, unknown>): Refusal => {
  const refused = textsIn(raw['refused']);
  return { ...(refused === undefined ? {} : { refused }), ...textAt(raw, 'asked'), ...textAt(raw, 'reason') };
};

const namedOf = (raw: unknown): Named | undefined =>
  isRecord(raw) && typeof raw['id'] === 'string' && typeof raw['name'] === 'string' ? { id: raw['id'], name: raw['name'] } : undefined;

const openIn = (raw: Record<string, unknown>): { readonly open?: true } => (raw['open'] === true ? { open: true } : {});

const partsOf = (raw: unknown): ReadonlyArray<Part> | undefined => {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((one: unknown) => {
    const named = namedOf(one);
    return named === undefined || !isRecord(one) ? [] : [{ ...named, ...refusalOf(one) }];
  });
};

// Parts that are there and cannot all be read make their entry one that is not whole.
const partsCut = (raw: unknown): boolean => raw !== undefined && (!Array.isArray(raw) || partsOf(raw)?.length !== raw.length);

const followOf = (raw: unknown): ChosenSource['follow'] => {
  if (!isRecord(raw)) return undefined;
  return { ...(raw['all'] === true ? { all: true } : {}), ...textAt(raw, 'chat') };
};

const kindIn = (raw: Record<string, unknown>): SourceKind | undefined => {
  const kind = raw['kind'];
  return typeof kind === 'string' && isSourceKind(kind) ? kind : undefined;
};

const sourceIn = (raw: unknown): ChosenSource | undefined => {
  const named = namedOf(raw);
  if (!isRecord(raw) || named === undefined || partsCut(raw['parts'])) return undefined;
  const kind = kindIn(raw);
  if (kind === undefined) return undefined;
  const [wanted, parts, follow, site] = [textsIn(raw['wanted']), partsOf(raw['parts']), followOf(raw['follow']), namedOf(raw['site'])];
  return {
    ...{ kind, ...named, ...refusalOf(raw), ...textAt(raw, 'webUrl'), ...textAt(raw, 'groupId'), ...textAt(raw, 'since'), ...openIn(raw) },
    ...(raw['unlisted'] === true ? { unlisted: true as const } : {}),
    ...(wanted === undefined ? {} : { wanted }),
    ...(parts === undefined ? {} : { parts }),
    ...(follow === undefined ? {} : { follow }),
    ...(site === undefined ? {} : { site }),
  };
};

const askIn = (raw: unknown): Asked['ask'] | undefined => {
  if (!isRecord(raw)) return undefined;
  const kept = Object.entries(raw).flatMap(([key, value]) =>
    typeof value === 'string' || value === true || Array.isArray(value) ? [[key, textsIn(value) ?? value] as const] : []
  );
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
};

const askedIn = (raw: unknown): Asked | undefined => {
  if (!isRecord(raw) || typeof raw['name'] !== 'string' || partsCut(raw['of'])) return undefined;
  const [kind, ask, of] = [kindIn(raw), askIn(raw['ask']), partsOf(raw['of'])];
  return kind === undefined || ask === undefined
    ? undefined
    : { kind, name: raw['name'], ask, ...refusalOf(raw), ...textAt(raw, 'since'), ...openIn(raw), ...(of === undefined ? {} : { of }) };
};

const malformed = (message: string): Result<never, ChosenError> => err({ kind: 'malformed', message });

// Read whole or not at all: an entry passed over would be a source that nobody misses.
export const parseChosen = (text: string): Result<Chosen, ChosenError> => {
  const parsed = parseJson(text);
  if (!parsed.ok) return malformed('it is not JSON');
  const raw = parsed.value;
  if (!isRecord(raw) || raw['version'] !== VERSION || !Array.isArray(raw['sources']) || !Array.isArray(raw['asked']))
    return malformed('it has another form than this version writes');
  const [sources, asked] = [raw['sources'].map(sourceIn), raw['asked'].map(askedIn)];
  const [whole, asks] = [sources.filter((one) => one !== undefined), asked.filter((one) => one !== undefined)];
  if (whole.length < sources.length || asks.length < asked.length) return malformed('one of its entries is not whole');
  return ok({ sources: whole, asked: asks });
};

export const serializeChosen = (chosen: Chosen): string => `${JSON.stringify({ version: VERSION, ...chosen }, undefined, 2)}\n`;
