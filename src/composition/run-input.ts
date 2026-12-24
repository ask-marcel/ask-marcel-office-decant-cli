import type { PruneRequest } from '../use-cases/run-prune.ts';
import type { UpdateInput } from '../use-cases/update-when-stale.ts';
import type { Options } from './options.ts';

export const MB = 1024 * 1024;

// What a sync or an update takes from the command line. Here and not in `main.ts`, which no test
// starts: an option read and never handed on would change nothing and say nothing.
export const runInputOf = (options: Options, prune?: PruneRequest): UpdateInput => ({
  command: options.command === 'update' ? 'update' : 'sync',
  siteId: options.siteId,
  siteUrl: options.siteUrl,
  groupId: options.groupId,
  todoListId: options.todoListId,
  teamId: options.teamId,
  notebookId: options.notebookId,
  listsSite: options.listsSite,
  planId: options.planId,
  driveIds: options.driveIds,
  maxBytes: options.maxSizeMb * MB,
  concurrency: options.concurrency,
  dryRun: options.dryRun,
  assumeYes: options.assumeYes,
  mailbox: options.mailbox,
  people: options.people,
  calendar: options.calendar,
  onedrive: options.onedrive,
  chats: options.chats,
  chat: options.chat,
  every: options.every,
  since: options.since,
  sinceDays: options.sinceDays,
  scope: options.scope,
  maxAgeMinutes: options.maxAgeMinutes,
  keepRunsDays: options.keepRunsDays,
  refresh: options.refresh,
  prune,
});
