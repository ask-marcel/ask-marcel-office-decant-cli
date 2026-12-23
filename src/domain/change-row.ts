import type { SourceKind } from './sync-state.ts';

// One item a run changed. A field added here goes in `docs/change-file.md` in the same change.
export type ChangeKind = 'added' | 'updated' | 'moved' | 'removed' | 'pruned';

// Whether the signed-in user made the change. `unknown` when the source does not say who did.
export type ChangeWho = 'me' | 'other' | 'unknown';

// The kind of source of a row: a synced source, or for a pruned row the archive and what `ask-marcel-office-sync get`
// fetched, which keep no state.
export type RowSourceKind = SourceKind | 'archive' | 'picked';

export type ChangeWhat =
  | 'new_message'
  | 'removed_message'
  | 'folder'
  | 'flag'
  | 'category'
  | 'importance'
  | 'read'
  | 'draft_body'
  | 'status'
  | 'due'
  | 'reply'
  | 'content'
  | 'time'
  | 'response'
  | 'bucket'
  | 'role';

// The fields every source fills, then the fields of one kind of source. A source-specific field
// left undefined is not written; one set to null is written as null.
export type Change = {
  readonly sourceKind: RowSourceKind;
  readonly source: string;
  readonly key: string;
  readonly kind: ChangeKind;
  readonly what: ReadonlyArray<ChangeWhat>;
  readonly who: ChangeWho;
  // The time of the change in Microsoft 365, absent when the source does not give one.
  readonly when?: string;
  // Relative to the knowledge base, with forward slashes.
  readonly path?: string;
  readonly previousPath?: string;
  readonly archivePath?: string;
  readonly threadId?: string;
  // The Graph id of a mail that moved, in the folder it is in now.
  readonly messageId?: string;
  readonly newMessageIds?: ReadonlyArray<string>;
  readonly removedMessageIds?: ReadonlyArray<string>;
  readonly folder?: string | null;
  readonly previousFolder?: string | null;
  // The Graph id of the group of a group inbox.
  readonly groupId?: string;
  // The id of a Teams chat, and the day of its note.
  readonly chatId?: string;
  readonly day?: string;
  readonly editedMessageIds?: ReadonlyArray<string>;
  // The Graph ids of the team and of the channel of a post.
  readonly teamId?: string;
  readonly channelId?: string;
};

export const RUNS_FOLDER = '_runs';
export const CHANGE_FILE = 'changes.jsonl';
export const DEFAULT_KEEP_RUNS_DAYS = 7;

const DAY = 86_400_000;

// The start of a run as UTC with milliseconds, so every stamp has the same length.
export const runTime = (at: string): string => new Date(Date.parse(at)).toISOString();

// A folder name Windows accepts that sorts as the time does: the run time with each colon a dash.
export const runFolderName = (at: string): string => runTime(at).replaceAll(':', '-');

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z$/;

// The run folders older than `days` before `at`. A name that is not a stamp is not a run folder.
export const expiredRunFolders = (names: ReadonlyArray<string>, at: string, days: number): ReadonlyArray<string> => {
  const oldest = runFolderName(new Date(Date.parse(at) - days * DAY).toISOString());
  return names.filter((name) => STAMP.test(name) && name < oldest);
};

const SPECIFIC: ReadonlyArray<readonly [keyof Change, string]> = [
  ['threadId', 'thread_id'],
  ['messageId', 'message_id'],
  ['newMessageIds', 'new_message_ids'],
  ['removedMessageIds', 'removed_message_ids'],
  ['folder', 'folder'],
  ['previousFolder', 'previous_folder'],
  ['groupId', 'group_id'],
  ['chatId', 'chat_id'],
  ['day', 'day'],
  ['editedMessageIds', 'edited_message_ids'],
  ['teamId', 'team_id'],
  ['channelId', 'channel_id'],
];

// One line of the change file: the common fields always, null when absent, then the fields of the
// source that it set.
export const changeLine = (at: string, change: Change): string =>
  JSON.stringify({
    run: runTime(at),
    source_kind: change.sourceKind,
    source: change.source,
    key: change.key,
    kind: change.kind,
    what: change.what,
    who: change.who,
    when: change.when ?? null,
    path: change.path ?? null,
    previous_path: change.previousPath ?? null,
    archive_path: change.archivePath ?? null,
    ...Object.fromEntries(SPECIFIC.filter(([field]) => change[field] !== undefined).map(([field, name]) => [name, change[field]])),
  });
