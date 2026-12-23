import { CHATS_FOLDER, parseChatsState, serializeChatsState } from '../domain/chat-state.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';
import { CHATS_STATE_FILE } from './sync-chats.ts';

// Chats filed by an earlier version do not say in which zone their days are counted. It is the zone that
// the knowledge base keeps, so it is written down with them before another zone takes its place.
export const rememberChatsZone = async (files: Files, logger: Logger, kbRoot: string, zone: string): Promise<void> => {
  const path = `${kbRoot}/${CHATS_FOLDER}/${CHATS_STATE_FILE}`;
  const text = await files.readText(path);
  const parsed = text.ok ? parseJson(text.value) : undefined;
  const state = parsed?.ok === true ? parseChatsState(parsed.value) : undefined;
  if (state?.ok !== true || state.value.zone !== undefined) return;
  const written = await files.writeText(path, serializeChatsState({ ...state.value, zone }));
  if (!written.ok) logger.warn('chats-zone.unkept', { cause: written.error.kind });
};
