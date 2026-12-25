import { expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { SOURCES, WHOLE, holding, worldOf } from '../test-helpers/repair-world.ts';
import { createSlowClock } from '../test-helpers/slow-clock.ts';
import { createPacedStates } from './paced-states.ts';
import { createSyncCalendar } from './sync-calendar.ts';

it('a repair of a meeting writes no note when the disk refuses its start, also when another save of the record was slow just before', async () => {
  const meeting = SOURCES.find(({ ask }) => ask.calendar === true);
  if (meeting === undefined) throw new Error('no meeting');
  const { files, path, held } = await holding(meeting, (note) => `${note}\nAsk Ben\n`);
  const record = files.written.get(meeting.state) ?? '';
  let saves = 0;
  const writeText: FilesFake['writeText'] = async (at, text) => {
    if (at === meeting.state) saves += 1;
    return at === meeting.state && saves > 1 ? err({ kind: 'write-failed', path: at, message: 'the disk is full' }) : files.writeText(at, text);
  };
  const states = createPacedStates({ ...files, writeText }, createSlowClock());
  const { done } = await states.during(async () => {
    await states.save(meeting.state, () => record);
    const clock = createClockFake('2026-09-10T10:00:00Z');
    const deps = { reader: createCalendarReaderFake(worldOf(WHOLE).calendar), clock, logger: createLoggerFake(), progress: createProgressFake() };
    return createSyncCalendar({ ...deps, files: states.files, saveNow: states.saveNow, kbRoot: 'kb', timezone: 'UTC' })({ dryRun: false, concurrency: 1 });
  });

  expect(done).toMatchObject({ ok: false, error: { step: 'saveState', message: 'the disk is full' } });
  expect(files.written.get(path)).toBe(held);
  expect([...files.written.keys()].filter((one) => one.includes('/_archive/'))).toStrictEqual([]);
  expect(saves).toBe(2);
  expect(files.written.get(meeting.state)).toBe(record);
});
