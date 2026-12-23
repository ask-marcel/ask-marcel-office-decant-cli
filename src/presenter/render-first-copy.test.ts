import { describe, expect, it } from 'bun:test';
import { renderListsRefused, renderNotComplete } from './render-picker.ts';

describe('saying what the first copy still misses', () => {
  it('is one line with a fixed start and every name', () => {
    expect(renderNotComplete(['Mailbox', 'Sales (Deals)', 'every To Do list'])).toBe('the first copy is not complete: Mailbox, Sales (Deals), every To Do list');
  });
});

describe('saying under the picker which lists are short', () => {
  it('names each kind of list one time, and what to do', () => {
    expect(renderListsRefused(['site', 'lists', 'todo', 'team', 'group', 'notebook', 'plan']).split('\n')).toEqual([
      'Microsoft did not give the list of sites, To Do lists, teams, group inboxes, notebooks, plans, so the choice above lacks some of them.',
      'Start again later to see them, or answer all: the next update then brings what is missing.',
    ]);
  });
});
