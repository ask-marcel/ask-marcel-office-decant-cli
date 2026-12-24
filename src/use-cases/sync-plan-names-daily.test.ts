import { describe, expect, it } from 'bun:test';
import type { PlanTask } from '../domain/planner.ts';
import { err } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { withGivenUpAgain } from './given-up-again.ts';
import { createLastTries } from './last-tries.ts';
import type { PlanReaderError } from './ports/plan-reader.ts';
import { createSyncPlan } from './sync-plan.ts';
import type { SourceRun } from './sync-site.ts';

// A name that Microsoft refused in three runs is asked for once a day, as every other item is.

const PLAN = { id: 'plan-1', title: 'Offsite 2026', groupId: 'group-1' };
const ROOT = 'kb/Planner/Offsite 2026';
const VENUE = `${ROOT}/To do/Book the venue.md`;
const BUSY: PlanReaderError = { kind: 'throttled', message: 'too many requests' };
const DENIED: PlanReaderError = { kind: 'permanent', status: 403, message: 'Access denied' };
const LABELS = 'labels';

const card = (assigneeIds: ReadonlyArray<string>, over: Partial<PlanTask> = {}): PlanTask => ({
  ...{ id: 't-venue', title: 'Book the venue', bucketId: 'b', orderHint: '1', percentComplete: 0, priority: 5, start: '', due: '', completed: '', created: '' },
  ...{ assigneeIds, labels: ['category1'], createdBy: 'Jane Doe', etag: 'W/"t-1"' },
  ...over,
});

type Asking = { readonly details?: ReadonlyArray<string>; readonly cards: ReadonlyArray<PlanTask>; readonly refused: ReadonlyArray<string>; readonly error?: PlanReaderError };

type Ran = SourceRun & { readonly asked: ReadonlyArray<string>; readonly withoutWaits: number };

// One run at that moment: the names it asked for, and how many of them with no wait. The people are
// called `Name of <id>`.
const planRun = async (files: FilesFake, now: string, { cards, refused, error = BUSY, details = [] }: Asking): Promise<Ran> => {
  const asked: string[] = [];
  const names = Object.fromEntries(cards.flatMap(({ assigneeIds }) => assigneeIds.map((id) => [id, `Name of ${id}`])));
  const labelNames = { [PLAN.id]: new Map([['category1', 'Urgent']]) };
  const reader = createPlanReaderFake({
    buckets: { [PLAN.id]: [{ id: 'b', name: 'To do', orderHint: '1' }] },
    tasks: { [PLAN.id]: cards },
    names,
    labelNames,
    failDetailsOf: details,
  });
  let withoutWaits = 0;
  const lastTries = createLastTries(async (work) => {
    withoutWaits += 1;
    return work();
  });
  const outcome = await createSyncPlan({
    reader: {
      ...reader,
      userName: async (id) => {
        asked.push(id);
        return refused.includes(id) ? err(error) : reader.userName(id);
      },
      labelNames: async (id) => {
        asked.push(LABELS);
        return refused.includes(LABELS) ? err(error) : reader.labelNames(id);
      },
    },
    files: { ...files, readText: withGivenUpAgain(files).readText },
    ...{ clock: createClockFake(now), logger: createLoggerFake(), progress: createProgressFake(), kbRoot: 'kb', lastTries },
  })({ plan: PLAN, dryRun: false, concurrency: 1 });
  if (!outcome.ok) throw new Error(outcome.error.message);
  return { ...outcome.value, asked, withoutWaits };
};

const givenUp = async (asking: Asking): Promise<FilesFake> => {
  const files = createFilesFake();
  for (const hour of ['06', '08', '10']) await planRun(files, `2026-09-12T${hour}:00:00Z`, asking);
  return files;
};

const PERSON_NOTE = [{ path: 'Book the venue', reason: 'the name of a person on this card could not be read: throttled: too many requests' }];
const LABELS_NOTE = [{ path: 'Offsite 2026', reason: 'the names of its labels could not be read: throttled: too many requests' }];

const NAMES = [
  { what: 'the name of a person', id: 'u-sam', note: PERSON_NOTE, other: LABELS, shown: '  - Name of u-sam\n' },
  { what: 'the names of the labels', id: LABELS, note: LABELS_NOTE, other: 'u-sam', shown: 'labels:\n  - Urgent\n' },
];

describe.each(NAMES)('$what, refused in three runs', ({ id, note, other, shown }) => {
  const refusing: Asking = { cards: [card(['u-sam'])], refused: [id] };
  const answering: Asking = { ...refusing, refused: [] };

  it('is not asked for again on the same day, stays in the report, and the other names are asked for', async () => {
    const files = await givenUp(refusing);

    const later = await planRun(files, '2026-09-12T12:00:00Z', refusing);

    expect(later.asked).toEqual([other]);
    expect(later.summary).toMatchObject({ converted: 0, failed: 0 });
    expect(later.notes.gaveUp).toBeUndefined();
    expect(later.notes.givenUp).toEqual(note);
  });

  it('is asked for one time on the next day, with no wait, and named when it is refused again', async () => {
    const files = await givenUp(refusing);

    const first = await planRun(files, '2026-09-13T06:00:00Z', refusing);
    const second = await planRun(files, '2026-09-13T08:00:00Z', refusing);

    expect(first.asked.filter((name) => name === id)).toHaveLength(1);
    expect(first.withoutWaits).toBe(1);
    expect(first.summary.failed).toBe(1);
    expect(first.notes.gaveUp).toEqual(note);
    expect(second.asked).toEqual([other]);
    expect(second.summary.failed).toBe(0);
  });

  it('comes on the card on the first day that it answers, and leaves the list of the refused', async () => {
    const files = await givenUp(refusing);

    const read = await planRun(files, '2026-09-13T06:00:00Z', answering);

    expect(files.written.get(VENUE)).toContain(shown);
    expect(read.notes.givenUp).toStrictEqual([]);
  });

  // The run that does not ask writes the card, which then still lacks the name.
  it('comes also on a card that was written by a run that did not ask', async () => {
    const files = await givenUp(refusing);
    const cards = [card(['u-sam'], { percentComplete: 50, etag: 'W/"t-2"' })];

    const between = await planRun(files, '2026-09-12T12:00:00Z', { ...refusing, cards });
    const lacking = files.written.get(VENUE);
    await planRun(files, '2026-09-13T06:00:00Z', { ...answering, cards });

    expect(between.summary.converted).toBe(1);
    expect(lacking).not.toContain(shown);
    expect(files.written.get(VENUE)).toContain(shown);
  });
});

describe('the names of many people, refused in three runs', () => {
  const ids = ['u-a', 'u-b', 'u-c', 'u-d'];
  const cards = [card(ids, { labels: [] })];

  // Three busy answers in a row end these tries: the name that waits longest is asked for first.
  it('do not keep a later name from its try: the next run goes on with the ones not asked for', async () => {
    const files = await givenUp({ cards, refused: ids });
    const refusing: Asking = { cards, refused: ['u-a', 'u-b', 'u-c'] };

    const first = await planRun(files, '2026-09-13T06:00:00Z', refusing);
    const landedAtOnce = files.written.get(VENUE)?.includes('Name of u-d');
    const nextDay = await planRun(files, '2026-09-14T06:00:00Z', refusing);

    expect(first.asked).toEqual([LABELS, 'u-a', 'u-b', 'u-c']);
    expect(first.summary.failed).toBe(3);
    expect(first.notes.givenUp).toHaveLength(4);
    expect(landedAtOnce).toBe(false);
    expect(nextDay.asked[1]).toBe('u-d');
    expect(files.written.get(VENUE)).toContain('Name of u-d');
  });

  it('are all asked for when the refusal is final, since Microsoft is not busy then', async () => {
    const asking: Asking = { cards, refused: ids, error: DENIED };
    const files = await givenUp(asking);

    const nextDay = await planRun(files, '2026-09-13T06:00:00Z', asking);

    expect(nextDay.asked).toEqual([LABELS, ...ids]);
    expect(nextDay.summary.failed).toBe(4);
  });
});

describe('the board of a plan whose card is out of tries', () => {
  it('is not drawn again by a run that does not ask for the card', async () => {
    const asking: Asking = { cards: [card(['u-sam'])], refused: [], details: ['t-venue'] };
    const files = await givenUp(asking);
    const board = `${ROOT}/_board.md`;
    await files.writeText(board, 'as it was');

    await planRun(files, '2026-09-12T12:00:00Z', asking);

    expect(files.written.get(board)).toBe('as it was');
  });
});
