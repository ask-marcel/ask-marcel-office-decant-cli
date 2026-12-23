import { ok } from '../domain/result.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { Files } from './ports/files.ts';

const MAIL_STATE = '/Mailbox/.sync-state.json';

// Inside a text of the state each quote is escaped, so only a key of its own reads like this.
const KNOWN = /"lostMail(?:Searched)?":/;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

// A mailbox state of version 0.3.0 or older says nothing of the search for lost mail. Put between the
// syncs and the disk, this says that such a state is owed it, so the first run after the update makes the
// search one time. A state that this version swept says that it is not.
export const withLostMailOwed = (files: Files): Files => ({
  ...files,
  readText: async (path) => {
    const text = await files.readText(path);
    if (!text.ok || !path.endsWith(MAIL_STATE) || KNOWN.test(text.value)) return text;
    const state = parseJson(text.value);
    return state.ok && isRecord(state.value) ? ok(JSON.stringify({ ...state.value, lostMail: { done: [], at: [], found: [] } })) : text;
  },
});
