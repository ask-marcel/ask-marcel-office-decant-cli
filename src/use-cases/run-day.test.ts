import { describe, expect, it } from 'bun:test';
import { archiveKeptFrom } from './prune.ts';
import { createRunDay } from './run-day.ts';

describe('the day of a run', () => {
  it('is the day on which it started, also past midnight, and that of now before any run', () => {
    let now = '2026-12-24';
    const { start, today } = createRunDay(() => now);
    expect(today()).toBe('2026-12-24');
    now = '2026-12-25';
    expect([today(), start()]).toEqual(['2026-12-25', '2026-12-25']);
    now = '2026-12-27';
    expect([today(), start(), today()]).toEqual(['2026-12-25', '2026-12-27', '2026-12-27']);
  });
});

describe('the first day of the archive that a prune leaves', () => {
  it('is as many days before the run as the prune says, and none when it does not prune the archive', () => {
    expect(archiveKeptFrom('2026-12-25', { days: 5, skip: ['mailbox'] })).toBe('2026-12-20');
    expect(archiveKeptFrom('2026-12-25', { days: 5, skip: ['archive'] })).toBe('');
    expect(archiveKeptFrom('2026-12-25', undefined)).toBe('');
  });
});
