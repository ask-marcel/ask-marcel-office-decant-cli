import { describe, expect, it } from 'bun:test';
import { keepsAllTodoLists, keepsOnlyChoices, knowsPeopleByOrder, namesReach, withAllTodoLists, withPeopleByOrder } from './sync-window.ts';
import type { SyncedSource } from './sync-state.ts';
import { followTodoLists } from './todo-follow.ts';

const held = (kind: SyncedSource['kind'], id: string, name: string): SyncedSource => ({ kind, id, name, lastRun: '2026-09-08T09:00:00Z', fileCount: 3 });

const TASKS = held('todo', 'list-1', 'Tasks');
const TRIP = held('todo', 'list-2', 'Trip');

describe('the sources of an update that takes every To Do list', () => {
  it('are those of the store as they are, then each list that the store does not hold', () => {
    const site = held('site', 'site-1', 'Trip');

    expect(followTodoLists([site, TASKS], [TASKS, TRIP])).toEqual({ held: [site, TASKS, { kind: 'todo', id: 'list-2', name: 'Trip', lastRun: '', fileCount: 0 }], clashing: [] });
  });

  it('a list that the listing does not hold is marked gone, and a source of another kind never is', () => {
    const team = held('team', 'team-1', 'Leadership');

    expect(followTodoLists([team, TASKS, TRIP], [TASKS]).held).toEqual([team, TASKS, { ...TRIP, gone: true }]);
  });

  it('a list made again under the name of a gone one, in any letter case, takes its place', () => {
    const followed = followTodoLists([TASKS, TRIP], [TASKS, { id: 'list-3', name: 'trip' }]);

    expect([followed.held.map((source) => source.id), followed.clashing]).toEqual([['list-1', 'list-3'], []]);
  });

  it('of two new lists with one name, the second clashes with the first', () => {
    const second = { id: 'list-4', name: 'Home' };

    const followed = followTodoLists([], [{ id: 'list-3', name: 'Home' }, second]);

    expect([followed.held.map((source) => source.id), followed.clashing]).toEqual([['list-3'], [second]]);
  });
});

describe('the choice of every To Do list in the settings', () => {
  it('joins the settings that are there, and starts a file where there is none', () => {
    expect(withAllTodoLists('{ "since": "2026-01-31", "pruneDays": 90 }')).toBe('{\n  "since": "2026-01-31",\n  "pruneDays": 90,\n  "todoLists": "all"\n}\n');
    expect(withAllTodoLists(undefined)).toBe('{\n  "todoLists": "all"\n}\n');
    expect(withAllTodoLists('not json')).toBe('{\n  "todoLists": "all"\n}\n');
  });

  it('is there only as the word all', () => {
    expect(['{ "todoLists": "all" }', '{ "todoLists": true }', '{ "since": "all" }', 'not json'].map(keepsAllTodoLists)).toEqual([true, false, false, false]);
  });

  it('is no reach, where a day, a count of days or a mistyped day is one', () => {
    expect(['{ "todoLists": "all" }', '{ "since": "2026/01/31" }', '{ "sinceDays": 7 }'].map(namesReach)).toEqual([false, true, true]);
  });
});

describe('the note in the settings that no plain update takes the people directory', () => {
  it('joins the settings that are there, and is read back only as that word', () => {
    const noted = withPeopleByOrder('{ "since": "all", "todoLists": "all" }');

    expect(JSON.parse(noted)).toEqual({ since: 'all', todoLists: 'all', peopleUpdate: 'by-order' });
    expect([noted, '{ "peopleUpdate": true }', '{}'].map(knowsPeopleByOrder)).toEqual([true, false, false]);
  });

  it('leaves the reach to be asked for when the settings hold a choice alone, and not when they hold a mistyped day or nothing', () => {
    expect(['{ "todoLists": "all" }', '{ "peopleUpdate": "by-order" }', '{ "peopleUpdate": "by-order", "since": "2026/01/31" }', '{}'].map(keepsOnlyChoices)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
