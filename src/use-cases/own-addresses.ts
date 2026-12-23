import { MAILBOX_NAME, parseMailboxState } from '../domain/mail-state.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { STATE_FILE_NAME } from './list-synced-sources.ts';
import type { Files } from './ports/files.ts';

// The addresses the mailbox sync kept for the signed-in user, as it kept them, with no call to Graph.
// Without a mailbox state, or with one that cannot be read, ask-marcel-office-sync knows none, and a row
// cannot say who made a change.
export const heldOwnAddresses = async (files: Files, kbRoot: string): Promise<ReadonlyArray<string>> => {
  const text = await files.readText(`${kbRoot}/${MAILBOX_NAME}/${STATE_FILE_NAME}`);
  const parsed = text.ok ? parseJson(text.value) : undefined;
  const state = parsed?.ok ? parseMailboxState(parsed.value) : undefined;
  return state?.ok ? state.value.ownAddresses : [];
};
