import { describe, expect, it } from 'bun:test';
import { parseOptions } from './options.ts';
import { runInputOf } from './run-input.ts';

const inputOf = (line: string): ReturnType<typeof runInputOf> => {
  const options = parseOptions(line.split(' '));
  if (!options.ok) throw new Error(options.error.message);
  return runInputOf(options.value);
};

describe('what the command line hands to a run', () => {
  it('the kinds of source an update takes and leaves out reach the run, with the max age beside them', () => {
    expect(inputOf('update --only mailbox,chats --skip chats --max-age 60')).toMatchObject({
      command: 'update',
      scope: { only: ['mailbox', 'chats'], skip: ['chats'] },
      maxAgeMinutes: 60,
    });
    expect(inputOf('update').scope).toBeUndefined();
  });

  it('every source flag of a sync reaches the run, and the size limit is counted in bytes', () => {
    expect(inputOf('--mailbox --people --calendar --onedrive --chats all --chat budget --teams all --max-size-mb 2 --dry-run')).toMatchObject({
      command: 'sync',
      mailbox: true,
      people: true,
      calendar: true,
      onedrive: true,
      chats: true,
      chat: 'budget',
      every: ['team'],
      maxBytes: 2_097_152,
      dryRun: true,
    });
  });

  it('a source named by its id, the day to reach back to and the settings of the run reach it too', () => {
    const named = inputOf(
      '--site-id s-1 --drive-id d-1 --group-id g-1 --todo-list l-1 --team t-1 --notebook n-1 --lists s-2 --plan p-1 --since 2026-01-01 --keep-runs 3 --concurrency 2 --refresh'
    );

    expect(named).toMatchObject({
      siteId: 's-1',
      driveIds: ['d-1'],
      groupId: 'g-1',
      todoListId: 'l-1',
      teamId: 't-1',
      notebookId: 'n-1',
      listsSite: 's-2',
      planId: 'p-1',
    });
    expect(named).toMatchObject({ since: '2026-01-01', keepRunsDays: 3, concurrency: 2, refresh: true });
    expect(inputOf('--site-url https://contoso.sharepoint.com/sites/espace').siteUrl).toBe('https://contoso.sharepoint.com/sites/espace');
    expect(inputOf('--mailbox --since-days 7').sinceDays).toBe(7);
    expect([inputOf('--mailbox').assumeYes, inputOf('--mailbox --yes').assumeYes]).toEqual([false, true]);
  });
});
