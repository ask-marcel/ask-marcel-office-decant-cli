import type { ReportEntry } from './report.ts';
import { bareSubject } from './thread-subject.ts';

// A conversation the sweep brought whose thread is not known yet: the headers that name it were refused.
// The cursors of the folders moved past its messages, so no later sweep brings them again, and what the
// next run needs to ask once more is kept here. `messageIds` is oldest first. `notFound` are the ones that
// Microsoft did not find when a run asked: it can be wrong one time, so a second run asks before they are gone.
export type Unresolved = {
  readonly messageIds: ReadonlyArray<string>;
  readonly last: string;
  readonly subject: string;
  readonly live: boolean;
  readonly reason: string;
  readonly notFound?: ReadonlyArray<string>;
};

export type UnresolvedMail = Readonly<Record<string, Unresolved>>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const textAt = (entry: Record<string, unknown>, key: string): string => {
  const value = entry[key];
  return typeof value === 'string' ? value : '';
};

const idsOf = (raw: unknown): ReadonlyArray<string> => (Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []);

export const notFoundIn = (ids: ReadonlyArray<string>): Pick<Unresolved, 'notFound'> => (ids.length === 0 ? {} : { notFound: ids });

// Absent when there is none, so a state with nothing to ask for stays as it was. An entry with no message
// cannot be asked for.
export const parseUnresolved = (raw: unknown): { readonly unresolved?: UnresolvedMail } => {
  if (!isRecord(raw)) return {};
  const kept = Object.entries(raw).flatMap(([id, entry]) => {
    const messageIds = isRecord(entry) ? idsOf(entry['messageIds']) : [];
    if (!isRecord(entry) || messageIds.length === 0) return [];
    const whole = { messageIds, last: textAt(entry, 'last'), subject: textAt(entry, 'subject'), live: entry['live'] === true, reason: textAt(entry, 'reason') };
    return [[id, { ...whole, ...notFoundIn(idsOf(entry['notFound'])) }] as const];
  });
  return kept.length === 0 ? {} : { unresolved: Object.fromEntries(kept) };
};

export const withUnresolved = <T extends { readonly unresolved?: UnresolvedMail }>(state: T, conversationId: string, entry: Unresolved): T => ({
  ...state,
  unresolved: { ...state.unresolved, [conversationId]: entry },
});

// Two entries of one conversation as one: the messages of both, `earlier` first. Neither knows all of them,
// so what one says of a flag or of the last day stands, whatever the other says.
export const joinedUnresolved = (earlier: Unresolved, kept: Unresolved): Unresolved => ({
  ...kept,
  messageIds: [...new Set([...earlier.messageIds, ...kept.messageIds])],
  last: kept.last < earlier.last ? earlier.last : kept.last,
  live: kept.live || earlier.live,
  ...notFoundIn([...new Set([...(earlier.notFound ?? []), ...(kept.notFound ?? [])])]),
});

// Named in each run until its thread is found, under the subject the reader knows it by.
export const unresolvedNotes = (unresolved: UnresolvedMail | undefined): ReadonlyArray<ReportEntry> =>
  Object.values(unresolved ?? {}).map((entry) => {
    const subject = bareSubject(entry.subject);
    return { path: `thread ${subject.length > 0 ? subject : '(no subject)'}`, reason: `its headers could not be read: ${entry.reason}` };
  });
