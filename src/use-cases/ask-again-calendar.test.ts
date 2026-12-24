import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import { NOT_CONVERTED } from '../domain/retry-policy.ts';
import { EVENT, depsOf } from '../test-helpers/ask-again-sources.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import type { CalendarReaderSeed } from '../test-helpers/calendar-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLastTries } from './last-tries.ts';
import type { CalendarReaderError } from './ports/calendar-reader.ts';
import type { RecordChanges } from './ports/record-changes.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import type { SourceRun } from './sync-site.ts';

const STATE = 'kb/Calendar/.sync-state.json';
const NAMED = { changes: [{ id: 'a', removed: false }] };
const FILE = { a: [{ id: 'att', name: 'Venues.xlsx', contentType: '', size: 1 }] };
const NOT_FOUND: CalendarReaderError = { kind: 'permanent', message: 'no such event', status: 404 };

type Turn = {
  readonly now: string;
  readonly seed?: CalendarReaderSeed;
  readonly since?: string;
  readonly refused?: CalendarReaderError;
  readonly noNote?: boolean;
  readonly attachment?: CalendarReaderError;
  // The events that `refused` is for. Absent, it is for each one.
  readonly only?: ReadonlyArray<string>;
  readonly concurrency?: number;
};

// `rows` is the kind of each row of the change file.
type Ran = { readonly done: SourceRun; readonly calls: ReadonlyArray<string>; readonly rows: ReadonlyArray<string> };

const calendarRun = async (files: FilesFake, turn: Turn): Promise<Ran> => {
  const fake = createCalendarReaderFake({ deltaLink: 'cursor', events: { a: EVENT }, attachments: FILE, ...turn.seed });
  const calls: string[] = [];
  const rows: string[] = [];
  const recordChanges: RecordChanges = async (changes) => {
    rows.push(...changes.map((change) => change.kind));
    return ok(undefined);
  };
  const reader: typeof fake = {
    ...fake,
    event: async (id) => {
      calls.push(id);
      return turn.refused === undefined || turn.only?.includes(id) === false ? fake.event(id) : err(turn.refused);
    },
    attachmentMarkdown: async (event, id) => (turn.attachment === undefined ? fake.attachmentMarkdown(event, id) : err(turn.attachment)),
  };
  const writeText: FilesFake['writeText'] = async (path, text) =>
    turn.noNote === true && path.endsWith('Offsite.md') ? err({ kind: 'write-failed', path, message: 'disk full' }) : files.writeText(path, text);
  const deps = depsOf({ files: { ...files, writeText }, now: turn.now, refused: false, first: false, lastTries: createLastTries(async (work) => work()) });
  const run = await createSyncCalendar({ ...deps, reader })({
    dryRun: false,
    concurrency: turn.concurrency ?? 1,
    recordChanges,
    ...(turn.since === undefined ? {} : { since: turn.since }),
  });
  if (!run.ok) throw new Error(run.error.message);
  return { done: run.value, calls, rows };
};

const HOURS = ['10', '11', '12'];

// Three runs of one day in which the delta names the event.
const failing = async (turn: Omit<Turn, 'now'>): Promise<FilesFake> => {
  const files = createFilesFake();
  for (const hour of HOURS) await calendarRun(files, { ...turn, now: `2026-09-10T${hour}:00:00Z`, seed: { ...NAMED, ...turn.seed } });
  return files;
};

const ledger = (files: FilesFake): object => (JSON.parse(files.written.get(STATE) ?? '{}') as { readonly retry?: object }).retry ?? {};

const held = (files: FilesFake, end: string): boolean => [...files.written.keys()].some((path) => path.startsWith('kb/Calendar/') && path.endsWith(end));

describe('an event given up that no run would write', () => {
  it('is asked for one time and forgotten when it is before the kept day', async () => {
    const files = await failing({ seed: { failListing: ['a'] } });

    const first = await calendarRun(files, { now: '2026-09-11T10:00:00Z', since: '2026-09-09' });
    const second = await calendarRun(files, { now: '2026-09-11T11:00:00Z', since: '2026-09-09' });

    expect([first.calls, second.calls]).toEqual([['a'], []]);
    expect(ledger(files)).toStrictEqual({});
    expect(held(files, 'Offsite.md')).toBe(true);
  });

  it('is asked for one time and forgotten when a prune deleted it', async () => {
    const files = await failing({ noNote: true });
    const state = JSON.parse(files.written.get(STATE) ?? '{}') as object;
    files.written.set(STATE, JSON.stringify({ ...state, prunedBefore: '2026-09-09' }));

    const first = await calendarRun(files, { now: '2026-09-11T10:00:00Z' });
    const second = await calendarRun(files, { now: '2026-09-11T11:00:00Z' });

    expect([first.calls, second.calls]).toEqual([['a'], []]);
    expect(ledger(files)).toStrictEqual({});
  });
});

describe('an event given up that the calendar does not hold any more, and that the delta never removes', () => {
  it('is asked for on the next day, then named no more', async () => {
    const files = await failing({ refused: NOT_FOUND });

    const next = await calendarRun(files, { now: '2026-09-11T10:00:00Z', refused: NOT_FOUND });
    const later = await calendarRun(files, { now: '2026-09-12T10:00:00Z', refused: NOT_FOUND });

    expect(next.done.summary.failed).toBe(0);
    expect(next.done.notes.givenUp).toStrictEqual([]);
    expect(next.rows).toStrictEqual([]);
    expect(later.calls).toStrictEqual([]);
  });

  // Its note is in the copy, and it cannot be read in three runs.
  const filedThenLost = async (): Promise<FilesFake> => {
    const files = createFilesFake();
    await calendarRun(files, { now: '2026-09-09T10:00:00Z', seed: NAMED });
    for (const hour of HOURS) await calendarRun(files, { now: `2026-09-10T${hour}:00:00Z`, seed: NAMED, refused: NOT_FOUND });
    expect(held(files, 'Offsite.md')).toBe(true);
    return files;
  };

  it('has its note put under the archive, as an event that the delta removes, with one row', async () => {
    const files = await filedThenLost();

    const { done, rows } = await calendarRun(files, { now: '2026-09-11T10:00:00Z', refused: NOT_FOUND });

    expect(held(files, 'Offsite.md')).toBe(false);
    expect([...files.written.keys()].filter((path) => path.startsWith('kb/_archive/') && path.endsWith('Offsite.md'))).toHaveLength(1);
    expect(done.summary.archived).toBe(1);
    expect(rows).toEqual(['removed']);
  });

  it('comes back to its place, one time, when the delta names it again', async () => {
    const files = await filedThenLost();
    const [place] = [...files.written.keys()].filter((path) => path.endsWith('Offsite.md'));
    await calendarRun(files, { now: '2026-09-11T10:00:00Z', refused: NOT_FOUND });

    const back = await calendarRun(files, { now: '2026-09-12T10:00:00Z', seed: NAMED });
    const again = await calendarRun(files, { now: '2026-09-13T10:00:00Z', seed: NAMED });

    expect([...files.written.keys()].filter((path) => !path.startsWith('kb/_archive/') && path.endsWith('Offsite.md'))).toEqual([place ?? '']);
    expect([back.rows, again.rows]).toEqual([['added'], []]);
  });

  for (const refused of [
    { kind: 'permanent', message: 'no access', status: 403 },
    { kind: 'permanent', message: 'no', status: 400 },
    { kind: 'permanent', message: 'no such event' },
    { kind: 'transient', message: 'no answer' },
  ] as const) {
    it(`keeps its note and its entry when the refusal is another one: ${JSON.stringify(refused)}`, async () => {
      const files = await filedThenLost();

      const { done, rows } = await calendarRun(files, { now: '2026-09-11T10:00:00Z', refused });

      expect(done.summary.failed).toBe(1);
      expect(rows).toStrictEqual([]);
      expect(held(files, 'Offsite.md')).toBe(true);
      expect(Object.keys(ledger(files))).toEqual(['a']);
    });
  }

  it('keeps its note when the calendar itself does not answer', async () => {
    const files = await filedThenLost();

    const { rows } = await calendarRun(files, { now: '2026-09-11T10:00:00Z', refused: NOT_FOUND, seed: { failOccurrences: NOT_FOUND } });

    expect(rows).toStrictEqual([]);
    expect(held(files, 'Offsite.md')).toBe(true);
    expect(Object.keys(ledger(files))).toEqual(['a']);
  });

  it('keeps every note when the delta of the calendar is refused, and the run ends', async () => {
    const files = await filedThenLost();

    expect(calendarRun(files, { now: '2026-09-11T10:00:00Z', refused: NOT_FOUND, seed: { failDelta: NOT_FOUND } })).rejects.toThrow('no such event');
    expect(held(files, 'Offsite.md')).toBe(true);
  });

  it('has three new tries when it failed before for its note, and not for its read', async () => {
    const files = await failing({ noNote: true });

    const { done } = await calendarRun(files, { now: '2026-09-11T10:00:00Z', refused: NOT_FOUND });

    expect(done.notes.failed).toHaveLength(1);
    expect(Object.keys(ledger(files))).toEqual(['a']);
  });
});

describe('many events given up while Microsoft is busy', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const events = Object.fromEntries(ids.map((id) => [id, { ...EVENT, id, subject: `Event ${id}` }]));
  const seed = { changes: ids.map((id) => ({ id, removed: false })), events };
  const busy: CalendarReaderError = { kind: 'transient', message: 'no answer' };

  it('are asked for three in a run, and the next run of the day goes on with the others', async () => {
    const files = await failing({ seed, refused: { kind: 'permanent', message: 'no' } });

    const first = await calendarRun(files, { now: '2026-09-11T10:00:00Z', seed: { events }, refused: busy });
    const second = await calendarRun(files, { now: '2026-09-11T11:00:00Z', seed: { events }, refused: busy });

    expect([first.calls, second.calls]).toEqual([
      ['a', 'b', 'c'],
      ['d', 'e'],
    ]);
  });

  it('count the attachments that did not come, and keep an event that was read and not written', async () => {
    const files = await failing({ seed: { ...seed, attachments: {}, failListing: ids } });

    const first = await calendarRun(files, { now: '2026-09-11T10:00:00Z', seed: { events, failListing: ids } });
    const second = await calendarRun(files, { now: '2026-09-11T11:00:00Z', seed: { events } });

    expect(first.calls).toEqual(['a', 'b', 'c']);
    expect(second.calls).toEqual(['d', 'e']);
    expect(Object.keys(ledger(files))).toEqual(['a', 'b', 'c']);
  });

  it('are all asked for when an attachment came and is damaged: that is no busy answer', async () => {
    const files = await failing({ seed: { ...seed, attachments: {}, failListing: ids } });
    const attachments = Object.fromEntries(ids.map((id) => [id, FILE.a]));

    const { calls } = await calendarRun(files, {
      now: '2026-09-11T10:00:00Z',
      seed: { events, attachments },
      attachment: { kind: 'transient', message: `${NOT_CONVERTED}xlsx parse failed: no zip` },
    });

    expect(calls).toEqual(ids);
  });

  it('leave one that was read when the tries stop before its write, and the next run writes it', async () => {
    const files = await failing({ seed, refused: { kind: 'permanent', message: 'no' } });

    await calendarRun(files, { now: '2026-09-11T10:00:00Z', seed: { events }, refused: busy, only: ['a', 'b', 'c'], concurrency: 4 });
    const before = [held(files, 'Event d.md'), ledger(files)];
    const second = await calendarRun(files, { now: '2026-09-11T11:00:00Z', seed: { events } });

    expect(before).toEqual([false, expect.objectContaining({ d: expect.objectContaining({ attempts: 3, asked: '2026-09-10' }) })]);
    expect(second.calls).toEqual(['d', 'e']);
    expect(held(files, 'Event d.md')).toBe(true);
  });
});

describe('the cursor of the calendar, while one event is refused on every day', () => {
  const calm = { ...EVENT, id: 'calm', subject: 'Standup' };
  const all = { ...FILE, calm: [] };
  const deltaLink = (files: FilesFake): unknown => (JSON.parse(files.written.get(STATE) ?? '{}') as { readonly deltaLink?: string }).deltaLink;

  // One run a day. The delta names each event while there is no cursor, as it does at Microsoft.
  const days = async (refusal: (day: number) => Partial<Turn>): Promise<{ readonly asked: ReadonlyArray<ReadonlyArray<string>>; readonly files: FilesFake }> => {
    const files = createFilesFake();
    const asked: Array<ReadonlyArray<string>> = [];
    for (let day = 10; day < 16; day += 1) {
      const { seed, ...turn } = refusal(day);
      const changes = deltaLink(files) === undefined ? ['a', 'calm'].map((id) => ({ id, removed: false })) : [];
      const ran = await calendarRun(files, { now: `2026-09-${String(day)}T10:00:00Z`, seed: { changes, events: { a: EVENT, calm }, attachments: all, ...seed }, ...turn });
      asked.push(ran.calls);
    }
    return { asked, files };
  };

  it('moves on after three runs, and only that event is asked for from then on', async () => {
    const { asked, files } = await days(() => ({ refused: { kind: 'permanent', message: 'no access', status: 403 }, only: ['a'] }));

    expect(asked).toEqual([['a', 'calm'], ['a', 'calm'], ['a', 'calm'], ['a', 'calm'], ['a'], ['a']]);
    expect(deltaLink(files)).toBe('cursor');
  });

  it('moves on as well when the event has another version in each run', async () => {
    const { asked, files } = await days((day) => ({ seed: { events: { a: { ...EVENT, lastModified: `2026-09-${String(day)}T09:00:00Z` }, calm }, failListing: ['a'] } }));

    expect(asked).toEqual([['a', 'calm'], ['a', 'calm'], ['a', 'calm'], ['a', 'calm'], ['a'], ['a']]);
    expect(Object.keys(ledger(files))).toEqual(['a']);
  });
});
