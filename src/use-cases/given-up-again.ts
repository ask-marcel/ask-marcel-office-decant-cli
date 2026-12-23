import { ok } from '../domain/result.ts';
import { MAX_CONVERSION_ATTEMPTS, canPass } from '../domain/retry-policy.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { STATE_FILE_NAME } from './list-synced-sources.ts';
import type { Files } from './ports/files.ts';

type Json = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

// Before every day a run can have, so the next run asks.
const LONG_AGO = '1970-01-01';

const withoutADay = (entry: unknown): entry is Json =>
  isRecord(entry) && typeof entry['attempts'] === 'number' && entry['attempts'] >= MAX_CONVERSION_ATTEMPTS && entry['asked'] === undefined;

const dated = (retry: Json, isOwed: (entry: Json) => boolean): Json =>
  Object.fromEntries(Object.entries(retry).map(([id, entry]) => [id, withoutADay(entry) && isOwed(entry) ? { ...entry, asked: LONG_AGO } : entry]));

const withLedger = (holder: Json, isOwed: (entry: Json) => boolean): Json => (isRecord(holder['retry']) ? { ...holder, retry: dated(holder['retry'], isOwed) } : holder);

const each = (): boolean => true;

// A document that cannot be converted stays given up: its reason says so.
const thatCanPass = (entry: Json): boolean => typeof entry['reason'] === 'string' && canPass(entry['reason']);

const withLibraries = (state: Json): Json =>
  isRecord(state['drives'])
    ? { ...state, drives: Object.fromEntries(Object.entries(state['drives']).map(([id, drive]) => [id, isRecord(drive) ? withLedger(drive, thatCanPass) : drive])) }
    : state;

// Version 0.3.0 gave an item up for good and kept no day of its last try. Put between the syncs and the
// disk, this gives each such entry a day long ago, so the first run asks for it again, and the once a
// day of every other item holds from there. Of the documents of a site, whose ledger sits in each library
// and keeps the kind of failure, only one that can still arrive gets a day.
export const withGivenUpAgain = (files: Files): Files => ({
  ...files,
  readText: async (path) => {
    const text = await files.readText(path);
    if (!text.ok || !path.endsWith(`/${STATE_FILE_NAME}`)) return text;
    const state = parseJson(text.value);
    if (!state.ok || !isRecord(state.value)) return text;
    if (!isRecord(state.value['retry']) && !isRecord(state.value['drives'])) return text;
    return ok(JSON.stringify(withLibraries(withLedger(state.value, each))));
  },
});
