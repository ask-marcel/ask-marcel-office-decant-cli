import { CHATS_FOLDER, parseChatsState, serializeChatsState } from '../domain/chat-state.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { Files } from './ports/files.ts';
import type { StepError } from './ports/step-error.ts';
import { CHATS_STATE_FILE } from './sync-chats.ts';

const unkept = (path: string, zone: string, error: { readonly kind: string; readonly message: string }): Result<never, StepError> =>
  err({ step: 'keepZone', cause: error.kind, message: `the time zone stays ${zone}, since ${path} cannot be read or written: ${error.message}. Run the same command again` });

// Chats filed by an earlier version do not say in which zone their days are counted. It is the zone that
// the knowledge base keeps, so it is written down with them before another zone takes its place. When it
// cannot be, the run must not go on: it would count in the new zone, and nothing would say the old one.
// A state that does not parse is started over by the sync of the chats, so it has no zone to keep.
export const rememberChatsZone = async (files: Files, kbRoot: string, zone: string): Promise<Result<undefined, StepError>> => {
  const path = `${kbRoot}/${CHATS_FOLDER}/${CHATS_STATE_FILE}`;
  const text = await files.readText(path);
  if (!text.ok) return text.error.kind === 'not-found' ? ok(undefined) : unkept(path, zone, text.error);
  const parsed = parseJson(text.value);
  const state = parsed.ok ? parseChatsState(parsed.value) : undefined;
  if (state?.ok !== true || state.value.zone !== undefined) return ok(undefined);
  const written = await files.writeText(path, serializeChatsState({ ...state.value, zone }));
  return written.ok ? ok(undefined) : unkept(path, zone, written.error);
};
