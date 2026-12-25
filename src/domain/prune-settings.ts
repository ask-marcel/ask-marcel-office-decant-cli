import type { Result } from './result.ts';
import { err, ok } from './result.ts';
import { ALL, startDay } from './sync-window.ts';
import { parseJson } from './utilities/parse-json.ts';

// The kinds of source a prune can leave out: the sources it prunes, a Loop workspace apart from the
// other sites, the archive and what `ask-marcel-office-sync get` fetched. People and SharePoint lists are never
// pruned, so they are not here.
export const PRUNE_KINDS = ['mailbox', 'calendar', 'todo', 'plan', 'site', 'loop', 'notebook', 'team', 'group', 'chats', 'archive', 'picked'] as const;

export type PruneKind = (typeof PRUNE_KINDS)[number];

export type PruneSettingsError = { readonly kind: 'bad-prune' };

const MAX_DAYS = 36_500;

export const PRUNE_DAYS_SHAPE = `a whole number of days from 1 to ${MAX_DAYS}`;

export const PRUNE_KINDS_SHAPE = `kinds from ${PRUNE_KINDS.join(', ')}, with commas`;

export const isPruneDays = (count: unknown): count is number => typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= MAX_DAYS;

// Digits only, as for `--since-days`: a sign, a point or a space is not a count somebody typed.
export const parsePruneDays = (text: string): Result<number, PruneSettingsError> => {
  const count = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  return isPruneDays(count) ? ok(count) : err({ kind: 'bad-prune' });
};

const isPruneKind = (text: string): text is PruneKind => (PRUNE_KINDS as ReadonlyArray<string>).includes(text);

// Each name between the commas must be a kind; an empty name is a typing error, not nothing.
export const parsePruneKinds = (text: string): Result<ReadonlyArray<PruneKind>, PruneSettingsError> => {
  const names = text.split(',');
  return names.every(isPruneKind) ? ok(names.filter(isPruneKind)) : err({ kind: 'bad-prune' });
};

// What `update --prune-older-than` keeps in `kb/.sync-settings.json` for each later sync.
export type KeptPrune = { readonly days: number; readonly skip: ReadonlyArray<PruneKind>; readonly keepFolders: ReadonlyArray<string> };

const PRUNE_KEYS = ['pruneDays', 'pruneSkip', 'pruneKeepFolders'] as const;

// Whether a settings file is one at all: empty, cut or no JSON object says nothing of what was chosen.
export const isSettingsFile = (text: string): boolean => {
  const raw = parseJson(text);
  return raw.ok && typeof raw.value === 'object' && raw.value !== null && !Array.isArray(raw.value);
};

const objectOf = (text: string | undefined): Record<string, unknown> => {
  const raw = text === undefined ? undefined : parseJson(text);
  return raw?.ok === true && typeof raw.value === 'object' && raw.value !== null && !Array.isArray(raw.value) ? { ...raw.value } : {};
};

const texts = (raw: unknown): ReadonlyArray<string> => (Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : []);

// What a prune leaves out and keeps, also in a file with no number: somebody who took the number out to stop the
// prune after each sync did not say that a prune by hand deletes more.
export const parseKeptRules = (text: string | undefined): Omit<KeptPrune, 'days'> => {
  const kept = objectOf(text);
  return {
    skip: texts(kept['pruneSkip']).filter((kind): kind is PruneKind => (PRUNE_KINDS as ReadonlyArray<string>).includes(kind)),
    keepFolders: texts(kept['pruneKeepFolders']),
  };
};

// None when the file keeps no number, or one that is not a number of days: no number, no prune.
export const parseKeptPrune = (text: string | undefined): KeptPrune | undefined => {
  const days = objectOf(text)['pruneDays'];
  return isPruneDays(days) ? { days, ...parseKeptRules(text) } : undefined;
};

// A value of a prune key that this version does not know, as it stands in the file, and what it knows.
export type UnknownPruneValue = { readonly key: string; readonly value: string; readonly known: string };

const isTextList = (raw: unknown): raw is ReadonlyArray<string> => Array.isArray(raw) && raw.every((entry) => typeof entry === 'string');

const KNOWN_VALUES: Readonly<Record<(typeof PRUNE_KEYS)[number], { readonly knows: (raw: unknown) => boolean; readonly known: string }>> = {
  pruneDays: { knows: isPruneDays, known: PRUNE_DAYS_SHAPE },
  pruneSkip: { knows: (raw) => isTextList(raw) && raw.every(isPruneKind), known: `a list of kinds from ${PRUNE_KINDS.join(', ')}` },
  pruneKeepFolders: { knows: isTextList, known: 'a list of folder names' },
};

// The first one, or none. A key that this version does not know is passed over: a newer version wrote it.
export const unknownPruneValue = (text: string): UnknownPruneValue | undefined => {
  const kept = objectOf(text);
  const key = PRUNE_KEYS.find((name) => kept[name] !== undefined && !KNOWN_VALUES[name].knows(kept[name]));
  return key === undefined ? undefined : { key, value: JSON.stringify(kept[key]), known: KNOWN_VALUES[key].known };
};

const asText = (kept: Record<string, unknown>): string => `${JSON.stringify(kept, undefined, 2)}\n`;

// The settings file with the prune number kept, or with no prune keys for `off`. The other keys stay.
export const withKeptPrune = (text: string | undefined, prune: KeptPrune | 'off'): string => {
  const kept = Object.fromEntries(Object.entries(objectOf(text)).filter(([key]) => !(PRUNE_KEYS as ReadonlyArray<string>).includes(key)));
  if (prune === 'off') return asText(kept);
  return asText({
    ...kept,
    pruneDays: prune.days,
    ...(prune.skip.length === 0 ? {} : { pruneSkip: prune.skip }),
    ...(prune.keepFolders.length === 0 ? {} : { pruneKeepFolders: prune.keepFolders }),
  });
};

// The keys that a new reach or a new zone leaves as they were.
const CARRIED_KEYS = [...PRUNE_KEYS, 'todoLists', 'peopleUpdate'] as const;

// A settings file written again for its reach or its zone, with the prune keys of the file before it, and
// its choice of every To Do list and the note on the people directory.
export const withPruneKeysOf = (before: string | undefined, next: string): string => {
  const earlier = objectOf(before);
  const carried = Object.fromEntries(CARRIED_KEYS.flatMap((key) => (earlier[key] === undefined ? [] : [[key, earlier[key]] as const])));
  return Object.keys(carried).length === 0 ? next : asText({ ...objectOf(next), ...carried });
};

// What a run asks for and what the knowledge base keeps, to check a window against a prune number.
export type WindowCheck = {
  readonly settingsFile: string;
  readonly today: string;
  readonly namedSince?: string;
  readonly namedSinceDays?: number;
  readonly keptSinceDays?: number;
  // The number this run gives, with the option that gave it, or off.
  readonly namedPrune?: { readonly days: number | 'off'; readonly option: string };
  readonly keptPrune?: number;
};

const pruneOf = (check: WindowCheck): { readonly days: number; readonly said: string } | undefined => {
  if (check.namedPrune?.days === 'off') return undefined;
  if (check.namedPrune !== undefined) return { days: check.namedPrune.days, said: `${check.namedPrune.option} ${check.namedPrune.days}` };
  return check.keptPrune === undefined ? undefined : { days: check.keptPrune, said: `pruneDays ${check.keptPrune} in ${check.settingsFile}` };
};

const sinceDaysOf = (check: WindowCheck): { readonly days: number; readonly said: string } | undefined => {
  if (check.namedSinceDays !== undefined) return { days: check.namedSinceDays, said: `--since-days ${check.namedSinceDays}` };
  if (check.namedSince !== undefined || check.keptSinceDays === undefined) return undefined;
  return { days: check.keptSinceDays, said: `sinceDays ${check.keptSinceDays} in ${check.settingsFile}` };
};

// Refused, with the words to say: a window that reaches further back than the prune number, since each
// sync would get back what the prune deletes, and a day given by hand before the prune limit.
export const windowRefusal = (check: WindowCheck): string | undefined => {
  const prune = pruneOf(check);
  if (prune === undefined) return undefined;
  const window = sinceDaysOf(check);
  if (window !== undefined && window.days > prune.days)
    return `${window.said} reaches further back than ${prune.said}: each sync gets back what prune deletes. Give --since-days ${prune.days} or less.`;
  const limit = startDay({ days: prune.days }, check.today);
  if (check.namedSince === undefined || (check.namedSince !== ALL && check.namedSince >= limit)) return undefined;
  return `--since ${check.namedSince} reaches before the prune limit ${limit} (${prune.said}): the next prune deletes what this run gets. Give a later day, or remove the number with --prune-older-than off.`;
};
