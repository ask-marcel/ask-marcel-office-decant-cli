import { describe, expect, it } from 'bun:test';
import { withPlanDays } from './plan-days.ts';

const noteOf = (body: string, source = '"https://planner.cloud.microsoft/webui/plan/p/view/board"'): string => `---\nsource: ${source}\n${body}\n`;
const right = (old: string, now: string): string =>
  withPlanDays(noteOf(old), noteOf(now))
    .slice(noteOf('').length - 1)
    .trimEnd();

describe('an older note of a plan', () => {
  it('has the days of the new one, where it had the day before', () => {
    for (const key of ['start', 'due', 'completed']) expect(right(`${key}: "2026-12-31"`, `${key}: "2027-01-01"`)).toBe(`${key}: "2027-01-01"`);
    expect(right('| To do | 2026-12-18 | 2026-12-18 | low |', '| To do | 2026-12-18 | 2026-12-19 | low |')).toBe('| To do | 2026-12-18 | 2026-12-19 | low |');
  });

  it('has the day a task was completed of the new one, where it had the day after', () => {
    expect(right('completed: "2027-01-01"', 'completed: "2026-12-31"')).toBe('completed: "2026-12-31"');
  });

  it('keeps every other line as it is', () => {
    for (const [old, now] of [
      ['due: 2026-12-17', 'due: 2026-12-19'],
      ['due: 2026-12-20', 'due: 2026-12-19'],
      ['| Venue | 2026-12-20 |', '| Venue | 2026-12-19 |'],
      ['completed: 2026-12-21', 'completed: 2026-12-19'],
      ['completed: none', 'completed: 2026-12-19'],
      ['due: 2026-12-18 mine', 'due: 2026-12-19'],
      ['We start on 2026-12-18', 'We start on 2026-12-19'],
      ['my due: 2026-12-18', 'my due: 2026-12-19'],
      ['due: 2026-12-18', 'due: 2026-12-18\ndue: 2026-12-19'],
    ] as const)
      expect(right(old, now)).toBe(old);
  });

  it('is told by its address, so a note of another source stays as it is', () => {
    const old = noteOf('due: 2026-12-18', '"https://example.com/"');
    expect(withPlanDays(old, noteOf('due: 2026-12-19'))).toBe(old);
  });
});
