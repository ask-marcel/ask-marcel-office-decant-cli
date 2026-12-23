import type { Result } from './result.ts';
import { err, ok } from './result.ts';
import { parseJson } from './utilities/parse-json.ts';

// What a person can open and the knowledge base does not hold. An update looks at it once in 24 hours, names what
// is new since the last look, and copies nothing of it. The file is a contract for the caller of an update.
export const NEW_SOURCES_FILE = '.new-sources.json';

const VERSION = 1;

const NEW_KINDS = ['team', 'group', 'site', 'channel', 'plan', 'library', 'notebook'] as const;
export type NewKind = (typeof NEW_KINDS)[number];

const PARENT_KINDS = ['team', 'group', 'site'] as const;
// The team of a channel, the group or the team of a plan, the site of a library or a notebook.
export type SourceParent = { readonly kind: (typeof PARENT_KINDS)[number]; readonly id: string; readonly name: string };

export type SeenSource = { readonly kind: NewKind; readonly id: string; readonly name: string; readonly parent?: SourceParent };

// `siteUrl` is the address of a site, or of the site with the files of a team or a group: those two are one entry, so a
// person is asked one time for both.
export type OpenSource = SeenSource & { readonly siteUrl?: string };

// `copy` holds the arguments that copy what the knowledge base does not hold of it. Absent, no command copies it.
export type NewSource = OpenSource & { readonly firstSeen: string; readonly copy?: ReadonlyArray<string> };

export type NewSources = {
  // Empty when no look got an answer yet.
  readonly lookedAt: string;
  readonly nextLookAt: string;
  // How many sources the first look found that the knowledge base does not hold. None of them is new.
  readonly firstLook: { readonly at: string; readonly notCopied: number };
  readonly new: ReadonlyArray<NewSource>;
  // The new teams and groups whose site Graph did not say yet. They are in `new` when it does.
  readonly waiting: ReadonlyArray<SeenSource>;
  // What the person does not want to be asked about again.
  readonly never: ReadonlyArray<SeenSource>;
  // What is not new: seen in an earlier look, or in the knowledge base.
  readonly known: ReadonlyArray<SeenSource>;
  // When each listing last gave an answer, by `scopeOf`.
  readonly answered: Readonly<Record<string, string>>;
  // The address of the site of each group, by the id of the group. Empty for a group with no site.
  readonly addresses: Readonly<Record<string, string>>;
  // The kinds with a listing that gave no answer in the last look.
  readonly failed: ReadonlyArray<NewKind>;
};

// One listing: every team, or the channels of one team.
export const scopeOf = (kind: NewKind, parent?: SourceParent): string => (parent === undefined ? kind : `${kind}:${parent.id}`);

export const keyOf = (source: { readonly kind: string; readonly id: string }): string => `${source.kind}:${source.id}`;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// A look that did not get to its end comes again on the same day, and not in the next update: what stopped it can last.
export const nextLookAfter = (at: string, isWhole: boolean): string => new Date(Date.parse(at) + (isWhole ? DAY : 6 * HOUR)).toISOString();

// A time that cannot be read, or one that no look would give, does not stop the looks for good.
export const isLookDue = (nextLookAt: string, now: string): boolean => {
  const left = Date.parse(nextLookAt) - Date.parse(now);
  return !(left > 0 && left <= DAY);
};

export const NOTHING_SEEN: NewSources = {
  lookedAt: '',
  nextLookAt: '',
  firstLook: { at: '', notCopied: 0 },
  new: [],
  waiting: [],
  never: [],
  known: [],
  answered: {},
  addresses: {},
  failed: [],
};

export const serializeNewSources = (sources: NewSources): string => `${JSON.stringify({ version: VERSION, ...sources }, undefined, 2)}\n`;

type Fields = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null;

const isText = (value: unknown): value is string => typeof value === 'string';

const isOneOf = <T extends string>(names: ReadonlyArray<T>, value: unknown): value is T => names.some((name) => name === value);

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const parentIn = (raw: unknown): SourceParent | undefined => {
  if (!isRecord(raw)) return undefined;
  const { kind, id, name } = raw;
  return isOneOf(PARENT_KINDS, kind) && isText(id) && isText(name) ? { kind, id, name } : undefined;
};

const seenIn = (raw: unknown): ReadonlyArray<SeenSource> => {
  if (!isRecord(raw)) return [];
  const { kind, id, name } = raw;
  if (!isOneOf(NEW_KINDS, kind) || !isText(id) || !isText(name)) return [];
  const parent = parentIn(raw['parent']);
  return [{ kind, id, name, ...(parent !== undefined && { parent }) }];
};

const newIn = (raw: unknown): ReadonlyArray<NewSource> =>
  seenIn(raw).map((seen) => {
    const { firstSeen, siteUrl, copy } = raw as Fields;
    return { ...seen, ...(isText(siteUrl) && { siteUrl }), firstSeen: isText(firstSeen) ? firstSeen : '', ...(Array.isArray(copy) && { copy: copy.filter(isText) }) };
  });

const textsIn = (raw: unknown): Readonly<Record<string, string>> =>
  isRecord(raw) ? Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => isText(entry[1]))) : {};

const firstLookIn = ({ at, notCopied }: Fields): NewSources['firstLook'] => ({ at: isText(at) ? at : '', notCopied: typeof notCopied === 'number' ? notCopied : 0 });

// `newer`: a later version of the program wrote it, so this one leaves it alone. `damaged`: the next look is a first one.
export type NewSourcesError = { readonly kind: 'damaged' | 'newer' };

// One entry that cannot be read is left out, and the rest is kept.
export const parseNewSources = (text: string): Result<NewSources, NewSourcesError> => {
  const parsed = parseJson(text);
  const raw = parsed.ok && isRecord(parsed.value) ? parsed.value : {};
  if (typeof raw['version'] === 'number' && raw['version'] > VERSION) return err({ kind: 'newer' });
  const { lookedAt, nextLookAt, firstLook, known } = raw;
  if (raw['version'] !== VERSION || !isRecord(firstLook) || !Array.isArray(known)) return err({ kind: 'damaged' });
  return ok({
    lookedAt: isText(lookedAt) ? lookedAt : '',
    nextLookAt: isText(nextLookAt) ? nextLookAt : '',
    firstLook: firstLookIn(firstLook),
    new: listOf(raw['new']).flatMap(newIn),
    waiting: listOf(raw['waiting']).flatMap(seenIn),
    never: listOf(raw['never']).flatMap(seenIn),
    known: known.flatMap(seenIn),
    answered: textsIn(raw['answered']),
    addresses: textsIn(raw['addresses']),
    failed: listOf(raw['failed']).filter((kind): kind is NewKind => isOneOf(NEW_KINDS, kind)),
  });
};
