import { describe, expect, it } from 'bun:test';
import { emptyCalendarState } from './calendar-state.ts';
import { emptyMailboxState } from './mail-state.ts';
import type { ThreadRecord } from './mail-state.ts';
import { calendarUnits } from './prune-calendar.ts';
import { mailUnits } from './prune-mail.ts';
import type { PruneUnit } from './prune-mail.ts';
import { judge } from './prune-rule.ts';
import { planUnits, todoUnits } from './prune-tasks.ts';
import { teamUnits } from './prune-team.ts';
import { emptyTeamState } from './team-state.ts';

// What the source holds now is newer than the item on disk: its last write failed, and the next run owes it.
const OWED = { attempts: 1, version: 'v2', name: 'Budget', reason: 'throttled: TooManyRequests' };

const verdicts = (units: ReadonlyArray<PruneUnit>): ReadonlyArray<unknown> => units.map((unit) => judge(unit.facts, '2026-11-25', new Set()));

const STAYS = { kind: 'keep', reason: 'state not known' };

describe('an old item that is owed another try stays, and one beside it that is owed nothing goes', () => {
  it('a mail thread', () => {
    const thread: ThreadRecord = {
      folder: 'f',
      conversationIds: ['c'],
      file: 'threads/f/note.md',
      messageIds: ['m1'],
      lastMessage: '2026-10-01T09:00:00Z',
      attachments: [],
      inlineImages: [],
      messages: [],
    };
    const state = { ...emptyMailboxState(), threads: { owed: thread, settled: thread }, retry: { owed: OWED } };

    expect(verdicts(mailUnits(state, 'kb/Mailbox', []))).toEqual([STAYS, { kind: 'prune', age: '2026-10-01T09:00:00Z' }]);
  });

  it('a post of a channel', () => {
    const post = { file: 'kb/Teams/Northwind/General/post.md', lastModified: '2026-09-02T09:00:00Z', title: 'Budget' };
    const empty = emptyTeamState('t1', 'Northwind');
    const state = { ...empty, channels: { general: { name: 'General', posts: { owed: post, settled: post } } }, retry: { owed: OWED } };

    expect(verdicts(teamUnits(state, { kbRoot: 'kb', source: 'Northwind', teamId: 't1' }))).toEqual([STAYS, { kind: 'prune', age: '2026-09-02T09:00:00Z' }]);
  });

  it('an event of the calendar', () => {
    const event = { file: 'kb/Calendar/budget.md', outputs: [], lastModified: '2026-09-01T09:00:00Z', subject: 'Budget' };
    const end = { end: '2026-09-01T10:00:00Z' };
    const state = { ...emptyCalendarState(), events: { owed: event, settled: event }, ages: { owed: end, settled: end }, retry: { owed: OWED } };

    expect(verdicts(calendarUnits(state, 'kb'))).toEqual([STAYS, { kind: 'prune', age: end.end }]);
  });

  it('an event out of tries for a file of it is aged by its own end, and one out of tries at a newer version stays', () => {
    const event = { file: 'kb/Calendar/budget.md', outputs: [], lastModified: '2026-09-01T09:00:00Z', subject: 'Budget' };
    const end = { end: '2026-09-01T10:00:00Z' };
    const out = { ...OWED, attempts: 3 };
    const retry = {
      file: { ...out, version: event.lastModified },
      waits: { ...OWED, version: event.lastModified },
      newer: { ...out, version: '2026-09-05T09:00:00Z' },
      unread: { ...out, version: 'unread' },
    };
    const each = <T>(value: T): Readonly<Record<string, T>> => Object.fromEntries(Object.keys(retry).map((id) => [id, value]));
    const state = { ...emptyCalendarState(), events: each(event), ages: each(end), retry };

    expect(verdicts(calendarUnits(state, 'kb'))).toEqual([{ kind: 'prune', age: end.end }, STAYS, STAYS, STAYS]);
  });

  it('a task of To Do and a task of Planner', () => {
    const ages = { owed: { completed: '2026-10-01' }, settled: { completed: '2026-10-01' } };
    const done = (status: string): { readonly file: string; readonly marks: { readonly status: string } } => ({ file: 'kb/tasks/send.md', marks: { status } });
    const tasks = (status: string): Readonly<Record<string, ReturnType<typeof done>>> => ({ owed: done(status), settled: done(status) });
    const gone = { kind: 'prune', age: '2026-10-01' };

    expect(verdicts(todoUnits({ sourceKind: 'todo', source: 'My Tasks', kbRoot: 'kb' }, tasks('completed'), ages, { owed: OWED }))).toEqual([STAYS, gone]);
    expect(verdicts(planUnits({ sourceKind: 'plan', source: 'Offsite', kbRoot: 'kb' }, tasks('100'), ages, { owed: OWED }))).toEqual([STAYS, gone]);
  });
});
