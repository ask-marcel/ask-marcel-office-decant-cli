import { describe, expect, it } from 'bun:test';
import { isDrawnPage } from './drawn-pages.ts';

describe('a page that the tool draws from all the others', () => {
  it.each([
    'Mailbox/_index.md',
    'Chats/_index.md',
    'Chats/Budget/_index.md',
    'To Do/Tasks/_index.md',
    'SharePoint sites/Papers/Documents/_index.md',
    'Loop workspaces/Ideas/Pages/_index.md',
    'OneDrive/Ana/Documents/_index.md',
    'Teams/Leads/General/_index.md',
    'SharePoint sites/Papers/_members.md',
    'Planner/Move/_board.md',
    'People/_org-chart.md',
    'Mailbox/_sync-report.md',
    'Chats/_sync-report.md',
    'Calendar/_sync-report.md',
    'People/_sync-report.md',
    'OneNote/Work/_sync-report.md',
    'Group inboxes/Finance/_sync-report.md',
  ])('is %s', (path) => {
    expect(isDrawnPage(path)).toBe(true);
  });

  it.each([
    'Calendar/2026-09-12/_index.md',
    'Calendar/2026-09-12/_sync-report.md',
    'Calendar/2026-09-12/Agenda.md',
    'OneNote/Work/Notes/_index.md',
    'OneNote/Work/Mailbox/_index.md',
    'To Do/Tasks/undated/_index.md',
    'Planner/Move/Doing/_board.md',
    'SharePoint sites/Papers/Documents/_members.md',
    'SharePoint sites/Papers/Documents/Old/_index.md',
    'Teams/Leads/General/2026-09-08/_index.md',
    'People/_index.md',
    'Mailbox/my_index.md',
  ])('is not %s, which came from a source', (path) => {
    expect(isDrawnPage(path)).toBe(false);
  });
});
