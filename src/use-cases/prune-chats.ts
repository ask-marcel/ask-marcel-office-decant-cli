import { chatIndexPage, chatsIndexPage } from '../domain/chat-index.ts';
import { CHATS_SOURCE, parseChatsState, serializeChatsState } from '../domain/chat-state.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import { INDEX_FILE } from '../domain/index-page.ts';
import { chatUnits, withoutChatDays } from '../domain/prune-chats.ts';
import type { PruneUnit } from '../domain/prune-mail.ts';
import { partsOf, withPruneMark, withReachNoted } from '../domain/prune-mark.ts';
import type { SourcePruneDeps } from './prune-mailbox.ts';
import { readState, saveState } from './prune-mailbox.ts';
import type { SourcePrune } from './prune-steps.ts';
import { CHATS_STATE_FILE, chatsRoot } from './sync-chats.ts';

const writePage = async (deps: SourcePruneDeps, path: string, text: string): Promise<void> => {
  const written = await deps.files.writeText(path, text);
  if (!written.ok) deps.logger.warn('index.failed', { path, cause: written.error.kind });
};

// The page of each chat that lost a day, and the page of all the chats, drawn again as the sync draws
// them.
const writeChatPages = async (deps: SourcePruneDeps, state: ChatsState, pruned: ReadonlyArray<PruneUnit>): Promise<void> => {
  const root = chatsRoot(deps.kbRoot);
  const touched = new Set(pruned.map((unit) => unit.row.chatId));
  for (const [chatId, record] of Object.entries(state.chats)) {
    if (!touched.has(chatId)) continue;
    await writePage(deps, `${root}/${record.folder}/${INDEX_FILE}`, chatIndexPage(record));
  }
  await writePage(deps, `${root}/${INDEX_FILE}`, chatsIndexPage(state, deps.timezone));
};

// The chats of the knowledge base, when it holds them: one state for all of them.
export const chatsPrunes = async (deps: SourcePruneDeps, limit: string): Promise<ReadonlyArray<SourcePrune>> => {
  const root = chatsRoot(deps.kbRoot);
  const path = `${root}/${CHATS_STATE_FILE}`;
  const loaded = await readState(deps, path, parseChatsState);
  if (loaded === undefined) return [];
  let current = loaded;
  return [
    {
      name: CHATS_SOURCE.name,
      root,
      units: chatUnits(loaded, deps.kbRoot),
      owed: loaded.pruneOwed ?? [],
      holds: (file) => Object.values(current.chats).some((chat) => Object.values(chat.days).some((day) => day.file === file || (day.held ?? []).includes(file))),
      commit: async (pruned, owed) => {
        current = withPruneMark(withReachNoted(withoutChatDays(current, pruned), partsOf(current.chats), deps.reach), limit, owed);
        return saveState(deps.files, path, serializeChatsState(current));
      },
      indexes: async (pruned) => writeChatPages(deps, current, pruned),
    },
  ];
};
