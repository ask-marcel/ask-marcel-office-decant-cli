import { describe, expect, it } from 'bun:test';
import { parseCalendarEvent } from './calendar-event.ts';

const master = (range: Record<string, unknown>): unknown => ({
  id: 'AAMkAGI-master',
  type: 'seriesMaster',
  recurrence: { pattern: { type: 'weekly', interval: 1, daysOfWeek: ['monday'] }, range },
});

describe('the end of the rule of a series', () => {
  it('a rule with no end, a rule with a last day, and a rule with a count each say how the series ends', () => {
    expect(parseCalendarEvent(master({ type: 'noEnd', startDate: '2026-01-05' }))?.seriesEnd).toBe('none');
    expect(parseCalendarEvent(master({ type: 'endDate', startDate: '2026-01-05', endDate: '2026-06-30' }))?.seriesEnd).toBe('2026-06-30');
    expect(parseCalendarEvent(master({ type: 'numbered', startDate: '2026-01-05', numberOfOccurrences: 10 }))?.seriesEnd).toBe('numbered');
  });

  it('an event with no rule, a rule of a kind ask-marcel-office-sync does not know, and a last day that is not there say nothing', () => {
    expect(parseCalendarEvent({ id: 'single' })).not.toHaveProperty('seriesEnd');
    expect(parseCalendarEvent(master({ type: 'someday' }))).not.toHaveProperty('seriesEnd');
    expect(parseCalendarEvent(master({ type: 'endDate' }))).not.toHaveProperty('seriesEnd');
    expect(parseCalendarEvent({ id: 'x', recurrence: { range: 'nope' } })).not.toHaveProperty('seriesEnd');
  });
});
