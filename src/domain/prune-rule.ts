import type { Result } from './result.ts';
import { err, ok } from './result.ts';
import { isBefore, startDay } from './sync-window.ts';

// One unit as a source sees it. `age` is the last moment it was live, when it is not live now and
// ask-marcel-office-sync can tell; `live` is why it is live now; `activity` is its last activity, which says whether a
// live unit is old enough to name; `unknown` is why ask-marcel-office-sync cannot tell its age.
export type UnitFacts = {
  readonly key: string;
  readonly age?: string;
  readonly live?: string;
  readonly activity?: string;
  readonly unknown?: string;
};

// Young units are neither pruned nor counted: only an old unit that stays is kept by a rule.
export type Verdict = { readonly kind: 'prune'; readonly age: string } | { readonly kind: 'young' } | { readonly kind: 'keep'; readonly reason: string };

const KEEP_LIST = 'in the keep list';
const DATE_NOT_KNOWN = 'date not known';

// The first day a unit must reach to stay: `days` before the day of the run, counted as
// `--since-days` counts, in the zone of the knowledge base.
export const limitDay = (days: number, today: string): string => startDay({ days }, today);

// The three fields of a change row, as one key.
export const keepKey = (sourceKind: string, source: string, key: string): string => `${sourceKind}\t${source}\t${key}`;

const keep = (reason: string): Verdict => ({ kind: 'keep', reason });

// A live unit is named only when its last activity is before the limit day: an open task from today is
// not news. A unit whose age ask-marcel-office-sync cannot tell always stays (rule 4).
export const judge = (unit: UnitFacts, limit: string, keepList: ReadonlySet<string>): Verdict => {
  if (unit.live !== undefined) return isBefore(unit.activity ?? '', limit) ? keep(unit.live) : { kind: 'young' };
  if (unit.age === undefined) return keep(unit.unknown ?? DATE_NOT_KNOWN);
  if (!isBefore(unit.age, limit)) return { kind: 'young' };
  return keepList.has(unit.key) ? keep(KEEP_LIST) : { kind: 'prune', age: unit.age };
};

export type KeepListError = { readonly kind: 'bad-line'; readonly line: number };

// A line with a tab is split at the tabs. Else the first word is the kind, the last word is the key,
// and the words between are the source, which can have spaces.
const fieldsOf = (line: string): ReadonlyArray<string> => {
  if (line.includes('\t')) return line.split('\t');
  const words = line.split(' ').filter((word) => word.length > 0);
  return [words.slice(0, 1).join(''), words.slice(1, -1).join(' '), words.slice(-1).join('')];
};

// Every unit the list names, or the number of the first line that names none.
export const parseKeepList = (text: string): Result<ReadonlySet<string>, KeepListError> => {
  const keys = new Set<string>();
  const lines = text.split('\n').map((line) => line.trimEnd());
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const fields = fieldsOf(line);
    if (fields.length !== 3 || fields.some((field) => field.length === 0)) return err({ kind: 'bad-line', line: index + 1 });
    keys.add(fields.join('\t'));
  }
  return ok(keys);
};
