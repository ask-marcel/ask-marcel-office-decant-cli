import { describe, expect, it } from 'bun:test';
import { retriedThreads, retryOf } from '../domain/mail-state.ts';
import { ASKED_SOURCES, EVENT, depsOf } from '../test-helpers/ask-again-sources.ts';
import type { Turn } from '../test-helpers/ask-again-sources.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import type { CalendarReaderFake, CalendarReaderSeed } from '../test-helpers/calendar-reader-fake.ts';
import { err } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import type { RenderThread } from './render-thread.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import { createSyncGroup } from './sync-group.ts';
import type { SourceRun } from './sync-site.ts';

const turnOn = (files: FilesFake, day: number): Turn => ({ files, now: `2026-09-${String(day)}T14:00:00Z`, refused: false, first: false });

const calendarRun = async (files: FilesFake, day: number, seed: CalendarReaderSeed): Promise<CalendarReaderFake> => {
  const reader = createCalendarReaderFake({ deltaLink: 'cursor', events: { a: EVENT }, ...seed });
  await createSyncCalendar({ ...depsOf(turnOn(files, day)), reader })({ dryRun: false, concurrency: 1 });
  return reader;
};

describe('a mail thread given up', () => {
  const retry = { conv: { attempts: 3, reason: 'transient: Graph is busy', asked: '2026-09-10' } };

  it('is asked for on a later day, and not without a day to compare', () => {
    expect(retriedThreads(retry, [], '2026-09-11')).toEqual(['conv']);
    expect(retriedThreads(retry, [], '2026-09-10')).toStrictEqual([]);
    expect(retriedThreads(retry, [])).toStrictEqual([]);
  });

  it('comes after the threads that still have tries, and the one that waits longest is first', () => {
    const later = { ...retry, longest: { ...retry.conv, asked: '2026-09-08' }, tried: { attempts: 1, reason: 'transient: Graph is busy' } };

    expect(retriedThreads(later, [], '2026-09-11')).toEqual(['tried', 'longest', 'conv']);
  });

  it('is read back without a day that is no text', () => {
    expect(retryOf({ attempts: 3, reason: 'x', asked: 5 })).toStrictEqual({ attempts: 3, reason: 'x' });
  });
});

describe('asking the calendar again for an event given up', () => {
  it('does not ask for an event that the same run learns is deleted, and forgets it', async () => {
    const files = createFilesFake();
    for (let run = 0; run < 3; run += 1) await calendarRun(files, 10, { changes: [{ id: 'a', removed: false }], failEvents: ['a'] });

    const gone = await calendarRun(files, 11, { changes: [{ id: 'a', removed: true }] });
    const after = await calendarRun(files, 12, { changes: [] });

    expect(gone.calls).not.toContain('event:a');
    expect(after.calls).not.toContain('event:a');
  });
});

describe('the heading of the report for an item given up', () => {
  for (const source of ASKED_SOURCES.filter(({ name }) => name.includes('mail thread'))) {
    it(`${source.name}: stands under it from the third run on, not before`, async () => {
      const files = createFilesFake();
      const reports: boolean[] = [];
      for (const hour of ['10', '11', '12']) {
        await source.run({ files, now: `2026-09-10T${hour}:00:00Z`, refused: true, first: hour === '10' });
        reports.push([...files.written].some(([path, text]) => path.endsWith('_sync-report.md') && text.includes('Failed 3 times. Tried again when the file changes')));
      }

      expect(reports).toEqual([false, false, true]);
    });
  }
});

describe('a thread of a group inbox given up, with a new post on the same day', () => {
  it('is named by the report of the run that asks for it in vain once more', async () => {
    const files = createFilesFake();
    const runAt = async (hour: number, lastDelivered: string): Promise<SourceRun> => {
      const reader = createGroupReaderFake({ threads: { g1: [{ id: 'conv', topic: 'Budget', lastDelivered, hasAttachments: false }] } });
      const refused: RenderThread = async () => err({ kind: 'transient', message: 'Graph is busy' });
      const deps = depsOf({ files, now: `2026-09-10T${String(hour)}:00:00Z`, refused: true, first: false });
      const run = await createSyncGroup({ ...deps, reader, renderThreadFor: () => refused })({
        group: { id: 'g1', name: 'Finance', mail: 'finance@example.com' },
        maxBytes: 1000,
        concurrency: 1,
        dryRun: false,
      });
      if (!run.ok) throw new Error(run.error.message);
      return run.value;
    };
    for (const hour of [10, 11, 12]) await runAt(hour, '2026-09-10T09:00:00Z');

    const { summary, notes } = await runAt(14, '2026-09-10T13:00:00Z');

    expect(summary.failed).toBe(1);
    expect(notes.gaveUp).toHaveLength(1);
  });
});
