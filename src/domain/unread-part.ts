// A list inside an entry (the replies of a post, the steps of a task) that the source refused beyond its
// first page. The reader puts it beside the entry under this key, and the entry is then not whole: its sync
// names it as failed and asks again, and files the others.
export const UNREAD_PART = 'askMarcelUnreadPart';

export type UnreadPart = {
  readonly reason: string;
  // Microsoft was busy or did not answer.
  readonly busy: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export const unreadPartOf = (entry: unknown): UnreadPart | undefined => {
  const found = isRecord(entry) ? entry[UNREAD_PART] : undefined;
  return isRecord(found) && typeof found['reason'] === 'string' ? { reason: found['reason'], busy: found['busy'] === true } : undefined;
};
