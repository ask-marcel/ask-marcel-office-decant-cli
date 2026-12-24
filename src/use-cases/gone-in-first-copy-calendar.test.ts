import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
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

const NOT_FOUND = { kind: 'permanent', message: 'not found', status: 404 } as const;
const BUSY = { kind: 'throttled', message: 'too many requests' } as const;
const EXPIRED = { kind: 'permanent', message: 'syncStateNotFound', status: 410 } as const;

// `rows` is the kind of each row of the change file.
type Ran = { readonly done: SourceRun; readonly calls: ReadonlyArray<string>; readonly rows: ReadonlyArray<string> };

const lastTries = createLastTries(async (work) => work());

const noteAt = (files: FilesFake, end: string): string | undefined => [...files.written.keys()].find((path) => path.endsWith(end));

const ledger = (files: FilesFake, state: string): object => (JSON.parse(files.written.get(state) ?? '{}') as { readonly retry?: object }).retry ?? {};

type EventTurn = { readonly now: string; readonly seed: CalendarReaderSeed; readonly since?: string; readonly refused?: CalendarReaderError };

const calendarRun = async (files: FilesFake, turn: EventTurn): Promise<Ran> => {
  const fake = createCalendarReaderFake({ events: { a: { ...EVENT, id: 'a' }, b: { ...EVENT, id: 'b', subject: 'Standup' } }, ...turn.seed });
  const rows: string[] = [];
  const recordChanges: RecordChanges = async (changes) => {
    rows.push(...changes.map((change) => change.kind));
    return ok(undefined);
  };
  const reader: typeof fake = {
    ...fake,
    event: async (id) => {
      const answer = await fake.event(id);
      return id === 'a' && turn.refused !== undefined ? err(turn.refused) : answer;
    },
  };
  const deps = depsOf({ files, now: turn.now, refused: false, first: false, lastTries });
  const input = { dryRun: false, concurrency: 1, recordChanges, ...(turn.since === undefined ? {} : { since: turn.since }) };
  const run = await createSyncCalendar({ ...deps, reader })(input);
  if (!run.ok) throw new Error(run.error.message);
  return { done: run.value, calls: fake.calls, rows };
};

const BOTH = [
  { id: 'a', removed: false },
  { id: 'b', removed: false },
];
const ONLY_B = [{ id: 'b', removed: false }];
const CALENDAR = 'kb/Calendar/.sync-state.json';

// A first copy whose pages were cut: both notes landed, and the calendar has no cursor yet.
const eventsWithoutCursor = async (): Promise<FilesFake> => {
  const files = createFilesFake();
  await calendarRun(files, { now: '2026-09-10T10:00:00Z', seed: { changes: BOTH } });
  return files;
};

describe('an event deleted before the calendar has its first cursor', () => {
  it('goes to the archive when a whole read does not name it and Microsoft does not have it', async () => {
    const files = await eventsWithoutCursor();
    const note = noteAt(files, 'Offsite.md') ?? '';

    const ran = await calendarRun(files, { now: '2026-09-11T10:00:00Z', seed: { changes: ONLY_B, deltaLink: 'one' }, refused: NOT_FOUND });

    expect(ran.rows).toEqual(['removed']);
    expect(ran.done.summary).toMatchObject({ archived: 1, failed: 0 });
    expect(files.written.has(note)).toBe(false);
    expect(noteAt(files, 'Offsite.md')).toContain('_archive/2026-09-11/');
    expect(ledger(files, CALENDAR)).toStrictEqual({});
  });

  it('goes to the archive also when the cursor of the calendar expired', async () => {
    const files = await eventsWithoutCursor();
    await calendarRun(files, { now: '2026-09-10T11:00:00Z', seed: { changes: BOTH, deltaLink: 'one' } });

    const ran = await calendarRun(files, { now: '2026-09-11T10:00:00Z', seed: { changes: ONLY_B, deltaLink: 'two', failCursors: { one: EXPIRED } }, refused: NOT_FOUND });

    expect(ran.rows).toEqual(['removed']);
  });

  it('goes to the archive also when the calendar is read again for an earlier day', async () => {
    const files = await eventsWithoutCursor();
    await calendarRun(files, { now: '2026-09-10T11:00:00Z', since: '2026-09-02', seed: { changes: BOTH, deltaLink: 'one' } });

    const seed = { changes: ONLY_B, changesFrom: { one: [] }, deltaLink: 'two' };
    const ran = await calendarRun(files, { now: '2026-09-11T10:00:00Z', since: '2026-09-01', seed, refused: NOT_FOUND });

    expect(ran.rows).toEqual(['removed']);
  });

  it('goes to the archive one time when it was out of tries before that read', async () => {
    const files = await eventsWithoutCursor();
    for (const hour of ['11', '12', '13']) await calendarRun(files, { now: `2026-09-10T${hour}:00:00Z`, seed: { changes: BOTH }, refused: BUSY });

    const ran = await calendarRun(files, { now: '2026-09-11T10:00:00Z', seed: { changes: ONLY_B, deltaLink: 'one' }, refused: NOT_FOUND });

    expect(ran.rows).toEqual(['removed']);
    expect(ran.done.summary.archived).toBe(1);
  });

  it('stays, and is not asked for, when the pages of the read were cut', async () => {
    const files = await eventsWithoutCursor();

    const ran = await calendarRun(files, { now: '2026-09-11T10:00:00Z', seed: { changes: ONLY_B }, refused: NOT_FOUND });

    expect(ran.calls).not.toContain('event:a');
    expect(noteAt(files, 'Offsite.md')).not.toContain('_archive');
  });

  it('stays, and is not asked for, when it is before the kept day', async () => {
    const files = await eventsWithoutCursor();

    const ran = await calendarRun(files, { now: '2026-09-11T10:00:00Z', since: '2027-01-01', seed: { changes: ONLY_B, deltaLink: 'one' }, refused: NOT_FOUND });

    expect(ran.calls).not.toContain('event:a');
    expect(noteAt(files, 'Offsite.md')).not.toContain('_archive');
  });

  it('goes to the archive when it is a series that began before the kept day, since a series is kept whatever its day', async () => {
    const files = createFilesFake();
    const series = { a: { ...EVENT, id: 'a', kind: 'seriesMaster' as const }, b: { ...EVENT, id: 'b', subject: 'Standup' } };
    await calendarRun(files, { now: '2026-09-10T10:00:00Z', seed: { changes: BOTH, events: series } });

    const ran = await calendarRun(files, { now: '2026-09-11T10:00:00Z', since: '2027-01-01', seed: { changes: ONLY_B, deltaLink: 'one' }, refused: NOT_FOUND });

    expect(ran.rows).toEqual(['removed']);
    expect(noteAt(files, 'Offsite.md')).toContain('_archive/');
  });

  it('stays as it is when Microsoft still has it, although the read did not name it', async () => {
    const files = await eventsWithoutCursor();

    const ran = await calendarRun(files, { now: '2026-09-11T10:00:00Z', seed: { changes: ONLY_B, deltaLink: 'one' } });

    expect(ran.calls).toContain('event:a');
    expect(ran.rows).toStrictEqual([]);
    expect(noteAt(files, 'Offsite.md')).not.toContain('_archive');
  });

  it('is asked for again in the next run when Microsoft did not answer', async () => {
    const files = await eventsWithoutCursor();

    const busy = await calendarRun(files, { now: '2026-09-11T10:00:00Z', seed: { changes: ONLY_B, deltaLink: 'one' }, refused: BUSY });
    expect(noteAt(files, 'Offsite.md')).not.toContain('_archive');
    expect(busy.rows).toStrictEqual([]);
    for (const day of ['12', '13', '14', '15'])
      await calendarRun(files, { now: `2026-09-${day}T10:00:00Z`, seed: { changesFrom: { one: [] }, deltaLink: 'one' }, refused: NOT_FOUND });

    expect(noteAt(files, 'Offsite.md')).toContain('_archive/');
    expect(ledger(files, CALENDAR)).toStrictEqual({});
  });
});

describe('a calendar read again for an earlier day, when that read is cut short', () => {
  it('is read for that day once more in the next run, so no event of the days between is missed', async () => {
    const files = createFilesFake();
    await calendarRun(files, { now: '2026-09-10T10:00:00Z', since: '2027-01-01', seed: { changes: BOTH, deltaLink: 'one' } });
    expect(noteAt(files, 'Offsite.md')).toBeUndefined();

    await calendarRun(files, { now: '2026-09-11T10:00:00Z', since: '2026-01-01', seed: { changes: [], changesFrom: { one: [] } } });
    await calendarRun(files, { now: '2026-09-11T11:00:00Z', since: '2026-01-01', seed: { changes: BOTH, changesFrom: { one: [] }, deltaLink: 'two' } });

    expect(noteAt(files, 'Offsite.md')).toBeDefined();
  });
});

describe('a prune of a calendar whose first copy never came to its end', () => {
  it.each([
    ['cut short', {}, undefined],
    ['held for an event that Microsoft refuses', { deltaLink: 'one' }, BUSY],
  ])('%s: an earlier day by hand brings the events before the prune', async (_why, link, refused) => {
    const files = createFilesFake();
    await calendarRun(files, { now: '2026-09-10T10:00:00Z', since: '2027-01-01', seed: { changes: BOTH, ...link }, ...(refused === undefined ? {} : { refused }) });
    files.written.set(CALENDAR, JSON.stringify({ ...(JSON.parse(files.written.get(CALENDAR) ?? '{}') as object), prunedBefore: '2027-01-01' }));

    await calendarRun(files, { now: '2026-09-10T11:00:00Z', since: '2020-01-01', seed: { changes: BOTH, deltaLink: 'one' } });

    expect(noteAt(files, 'Offsite.md')).toBeDefined();
  });
});

describe('two events that Microsoft does not have, in one whole read', () => {
  it('both go: one that has a note, and one that never landed and is out of tries', async () => {
    const files = await eventsWithoutCursor();
    const named = [...BOTH, { id: 'c', removed: false }];
    for (const hour of ['11', '12', '13']) await calendarRun(files, { now: `2026-09-10T${hour}:00:00Z`, seed: { changes: named } });

    const reader = createCalendarReaderFake({ changes: ONLY_B, deltaLink: 'one', events: { b: { ...EVENT, id: 'b', subject: 'Standup' } } });
    const deps = depsOf({ files, now: '2026-09-11T10:00:00Z', refused: false, first: false, lastTries });
    await createSyncCalendar({ ...deps, reader: { ...reader, event: async (id) => (id === 'b' ? reader.event(id) : err(NOT_FOUND)) } })({ dryRun: false, concurrency: 1 });

    expect(noteAt(files, 'Offsite.md')).toContain('_archive/');
    expect(ledger(files, CALENDAR)).toStrictEqual({});
  });
});
