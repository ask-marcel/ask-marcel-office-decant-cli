import { describe, expect, it } from 'bun:test';
import { UNDATED_DAY, markedDayIn } from './zoned-day.ts';

// Microsoft 365 keeps a day with no time as the midnight that starts it, in the zone of the person who
// gave it, and answers with that midnight in UTC.
describe('the day that a midnight stands for', () => {
  it('a midnight of the zone of the run is the day it starts, also in a zone more than half a day from UTC', () => {
    expect(markedDayIn('2026-12-23T16:00:00Z', 'Asia/Shanghai')).toBe('2026-12-24');
    expect(markedDayIn('2026-12-24T05:00:00Z', 'America/New_York')).toBe('2026-12-24');
    expect(markedDayIn('2026-12-23T11:00:00Z', 'Pacific/Auckland')).toBe('2026-12-24');
    expect(markedDayIn('2026-12-23T18:30:00Z', 'Asia/Kolkata')).toBe('2026-12-24');
  });

  it('a midnight of another zone, east or west, is the day it starts there, also when the run counts its days in UTC', () => {
    expect(markedDayIn('2026-12-23T16:00:00Z', 'UTC')).toBe('2026-12-24');
    expect(markedDayIn('2026-12-24T08:00:00Z', 'UTC')).toBe('2026-12-24');
    expect(markedDayIn('2026-12-23T18:15:00Z', 'UTC')).toBe('2026-12-24');
    expect(markedDayIn('2026-12-23T16:00:00Z', 'America/New_York')).toBe('2026-12-24');
    expect(markedDayIn('2026-12-23T12:00:00Z', 'UTC')).toBe('2026-12-24');
    expect(markedDayIn('2026-12-23T11:45:00Z', 'UTC')).toBe('2026-12-23');
  });

  it('a midnight in UTC is that day in every zone, also west of UTC, where it is still the evening before', () => {
    expect(['UTC', 'Asia/Shanghai', 'America/New_York', 'America/Los_Angeles'].map((zone) => markedDayIn('2026-12-24T00:00:00Z', zone))).toEqual([
      '2026-12-24',
      '2026-12-24',
      '2026-12-24',
      '2026-12-24',
    ]);
  });

  it('a time that is no midnight anywhere is a moment, and belongs to the day of the zone', () => {
    expect(markedDayIn('2026-12-23T16:07:21Z', 'UTC')).toBe('2026-12-23');
    expect(markedDayIn('2026-12-23T16:07:21Z', 'Asia/Shanghai')).toBe('2026-12-24');
    expect(markedDayIn('2026-12-24T03:20:00Z', 'America/New_York')).toBe('2026-12-23');
  });

  it('text that is no time gives the day of a message with no time', () => {
    expect(markedDayIn('soon', 'UTC')).toBe(UNDATED_DAY);
  });
});
