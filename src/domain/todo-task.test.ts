import { describe, expect, it } from 'bun:test';
import { parseTodoTask } from './todo-task.ts';

const graphTask = {
  '@odata.etag': 'W/"gHYcqBAAAA=="',
  id: 'AAMkAGI-task',
  title: 'Book the venue',
  status: 'completed',
  importance: 'high',
  isReminderOn: false,
  createdDateTime: '2026-08-01T09:00:00.0000000Z',
  lastModifiedDateTime: '2026-09-08T16:20:11.0000000Z',
  body: { content: 'Ask for the September rate.', contentType: 'text' },
  dueDateTime: { dateTime: '2026-09-12T00:00:00.0000000', timeZone: 'UTC' },
  completedDateTime: { dateTime: '2026-09-08T00:00:00.0000000', timeZone: 'UTC' },
  categories: ['Work'],
  checklistItems: [
    { id: 's1', displayName: 'Shortlist three', isChecked: true },
    { id: 's2', displayName: 'Call them', isChecked: false },
  ],
  linkedResources: [{ id: 'l1', webUrl: 'https://tenant.sharepoint.com/sites/X/Contract.docx', applicationName: 'Microsoft Word', displayName: 'Contract draft' }],
};

describe('reading a Microsoft To Do task as Graph answers for it', () => {
  it('a task carries what names it, what dates it, what it says, and the steps and links hanging off it', () => {
    expect(parseTodoTask(graphTask)).toEqual({
      id: 'AAMkAGI-task',
      title: 'Book the venue',
      status: 'completed',
      importance: 'high',
      notes: 'Ask for the September rate.',
      created: '2026-08-01T09:00:00.0000000Z',
      lastModified: '2026-09-08T16:20:11.0000000Z',
      due: '2026-09-12',
      completed: '2026-09-08',
      categories: ['Work'],
      steps: [
        { text: 'Shortlist three', done: true },
        { text: 'Call them', done: false },
      ],
      links: [{ name: 'Contract draft', url: 'https://tenant.sharepoint.com/sites/X/Contract.docx', application: 'Microsoft Word' }],
    });
  });

  it('a due date and a completion date are days, since To Do has no time of day for either, and the zone they were entered in is dropped with the rest of the pair', () => {
    const parsed = parseTodoTask({ ...graphTask, dueDateTime: { dateTime: '2026-12-31T00:00:00.0000000', timeZone: 'Asia/Shanghai' } });

    expect(parsed?.due).toBe('2026-12-31');
  });

  // To Do keeps a due day as midnight where the task was made, and Graph answers in UTC: 2 June made
  // in Shanghai comes back as 16:00 on 1 June, and cutting the date off that string gave 1 June.
  it('a due day and a completion day that Graph gives in UTC are read in the zone the run counts its days in', () => {
    const atMidnightIn = (dateTime: string): { dateTime: string; timeZone: string } => ({ dateTime, timeZone: 'UTC' });
    const shanghai = parseTodoTask(
      { ...graphTask, dueDateTime: atMidnightIn('2027-06-01T16:00:00.0000000'), completedDateTime: atMidnightIn('2027-06-01T16:00:00.0000000') },
      'Asia/Shanghai'
    );
    const newYork = parseTodoTask({ ...graphTask, dueDateTime: atMidnightIn('2027-06-02T04:00:00.0000000') }, 'America/New_York');
    const unzoned = parseTodoTask({ ...graphTask, dueDateTime: { dateTime: '2027-06-01T16:00:00.0000000' } }, 'Asia/Shanghai');

    expect([shanghai?.due, shanghai?.completed, newYork?.due, unzoned?.due]).toEqual(['2027-06-02', '2027-06-02', '2027-06-02', '2027-06-02']);
  });

  it("a day that Graph gives in a named zone is that zone's own day, whatever zone the run counts in", () => {
    expect(parseTodoTask({ ...graphTask, dueDateTime: { dateTime: '2026-12-31T00:00:00.0000000', timeZone: 'Asia/Shanghai' } }, 'America/New_York')?.due).toBe('2026-12-31');
  });

  it('a task with no id is no task, since nothing could be fetched or filed under it', () => {
    expect(parseTodoTask({ title: 'No id here' })).toBeUndefined();
    expect(parseTodoTask('not a record')).toBeUndefined();
  });

  it('a bare task, with no notes, no dates, no category and nothing expanded, is still a task', () => {
    expect(parseTodoTask({ id: 'AAMkAGI-bare', title: 'Water the plants', status: 'notStarted' })).toEqual({
      id: 'AAMkAGI-bare',
      title: 'Water the plants',
      status: 'notStarted',
      importance: 'normal',
      notes: '',
      created: '',
      lastModified: '',
      due: '',
      completed: '',
      categories: [],
      steps: [],
      links: [],
    });
  });

  it('a task Graph answered with an id and nothing else is blank in every field, never holed', () => {
    expect(parseTodoTask({ id: 'AAMkAGI-blank' })).toEqual({
      id: 'AAMkAGI-blank',
      title: '',
      status: '',
      importance: 'normal',
      notes: '',
      created: '',
      lastModified: '',
      due: '',
      completed: '',
      categories: [],
      steps: [],
      links: [],
    });
  });

  it('a body Graph sent as something other than a record leaves the notes empty rather than ending the read', () => {
    expect(parseTodoTask({ ...graphTask, body: 'just a string' })?.notes).toBe('');
  });

  it('a checklist and a link collection Graph sent as something other than arrays read as none of each', () => {
    const parsed = parseTodoTask({ ...graphTask, checklistItems: 'not an array', linkedResources: 7, categories: 'Work' });

    expect(parsed?.steps).toHaveLength(0);
    expect(parsed?.links).toHaveLength(0);
    expect(parsed?.categories).toHaveLength(0);
  });

  it('a step Graph answered without a name, and a link with no address, are dropped rather than written as blanks', () => {
    const parsed = parseTodoTask({
      ...graphTask,
      checklistItems: [{ id: 's1', isChecked: true }, 'not a record'],
      linkedResources: [{ id: 'l1', displayName: 'Nowhere' }],
    });

    expect(parsed?.steps).toHaveLength(0);
    expect(parsed?.links).toHaveLength(0);
  });

  it('a category list Graph answered with something other than strings keeps only the strings', () => {
    expect(parseTodoTask({ ...graphTask, categories: ['Work', 7, null] })?.categories).toEqual(['Work']);
  });
});

// A server often runs in UTC, and a knowledge base that was told no zone keeps the zone of its machine.
describe('the due day of a task in a zone that is not the one it was given in', () => {
  const dueAt = (dateTime: string, zone?: string): string | undefined => parseTodoTask({ id: 'AAMkAGI-due', dueDateTime: { dateTime, timeZone: 'UTC' } }, zone)?.due;

  it('a day given in Shanghai is that day for a run that counts in UTC, and for one that counts west of UTC', () => {
    expect([dueAt('2026-12-23T16:00:00.0000000'), dueAt('2026-12-23T16:00:00.0000000', 'Etc/UTC'), dueAt('2026-12-23T16:00:00.0000000', 'America/New_York')]).toEqual([
      '2026-12-24',
      '2026-12-24',
      '2026-12-24',
    ]);
  });

  it('a day given as midnight in UTC is that day for a run that counts west of UTC', () => {
    expect(dueAt('2026-12-24T00:00:00.0000000', 'America/New_York')).toBe('2026-12-24');
  });

  it('a completion is read the same way, and a completion with a time of day is the day of the zone', () => {
    const completedAt = (dateTime: string): string | undefined =>
      parseTodoTask({ id: 'AAMkAGI-done', completedDateTime: { dateTime, timeZone: 'UTC' } }, 'America/New_York')?.completed;

    expect(completedAt('2026-12-23T16:00:00.0000000')).toBe('2026-12-24');
    expect(completedAt('2026-12-24T02:11:09.0000000')).toBe('2026-12-23');
  });
});

describe('what a task keeps for the pruning and for its note', () => {
  it('a task with a rule to come again is marked as one that repeats, and a task done once carries no such mark', () => {
    const weekly = { ...graphTask, recurrence: { pattern: { type: 'weekly', interval: 1 }, range: { type: 'noEnd', startDate: '2026-09-12' } } };

    expect(parseTodoTask(weekly)?.repeats).toBe(true);
    expect(Object.keys(parseTodoTask(graphTask) ?? {})).not.toContain('repeats');
  });

  it('a task whose empty fields Graph answered as null is read as a task without them, and does not repeat', () => {
    const empty = { id: 'AAMkAGI-null', title: 'Water the plants', body: null, dueDateTime: null, completedDateTime: null, recurrence: null };

    expect(parseTodoTask(empty)).toStrictEqual(parseTodoTask({ id: 'AAMkAGI-null', title: 'Water the plants' }));
  });

  it('a completion given late in the evening of a named zone is that day, not the day after', () => {
    const lateInShanghai = { dateTime: '2026-12-31T23:30:00.0000000', timeZone: 'Asia/Shanghai' };

    expect(parseTodoTask({ ...graphTask, completedDateTime: lateInShanghai })?.completed).toBe('2026-12-31');
  });

  it('a link with neither a name nor an application keeps its address, with both left empty', () => {
    const url = 'https://tenant.sharepoint.com/sites/X/Contract.docx';

    expect(parseTodoTask({ ...graphTask, linkedResources: [{ id: 'l1', webUrl: url }] })?.links).toEqual([{ name: '', url, application: '' }]);
  });
});
