import { parseJson } from './utilities/parse-json.ts';

// When the last update that finished started, kept beside the knowledge base so that an update asked
// with a max age can do nothing when one ran a short time ago. Anything that is not a time reads as no
// record: the worst a bad record can cost is one update too many.
// `at` is the start of the last full update, the only time `--max-age` reads. `last_run` is the start
// of the last run that finished, full or named, so a named run never passes for a full update.
// `problems` is there only when that full update could not write all of its problem file, for a program
// that reads the file: an item it does not find there is no proof that all came.
// JSON.stringify leaves out a field whose value is undefined.
const UNWRITTEN = 'unwritten';

export type LastUpdate = { readonly at?: string; readonly unwritten?: boolean };

export const serializeLastUpdate = (at: string | undefined, lastRun?: string, unwritten = false): string =>
  `${JSON.stringify({ at, last_run: lastRun, problems: unwritten ? UNWRITTEN : undefined }, undefined, 2)}\n`;

const fieldOf = (text: string, key: 'at' | 'problems'): unknown => {
  const raw = parseJson(text);
  return raw.ok ? (raw.value as Partial<Record<string, unknown>> | null)?.[key] : undefined;
};

export const parseLastUpdate = (text: string): string | undefined => {
  const at = fieldOf(text, 'at');
  return typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? at : undefined;
};

export const lacksProblems = (text: string): boolean => fieldOf(text, 'problems') === UNWRITTEN;
