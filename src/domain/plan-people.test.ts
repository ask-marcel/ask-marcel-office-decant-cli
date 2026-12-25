import { describe, expect, it } from 'bun:test';
import { withPlanPeople } from './plan-people.ts';

const NAMES = new Map([
  ['u1', 'Ana'],
  ['0b1c', 'Ben | Sales'],
  ['u3', 'Yes'],
]);
const noteOf = (body: string, source = 'https://planner.cloud.microsoft/webui/plan/p/view/board'): string => `---\nsource: ${source}\n${body}\n`;
const named = (body: string, names: ReadonlyMap<string, string> = NAMES): string =>
  withPlanPeople(noteOf(body), names)
    .slice(noteOf('').length - 1)
    .trimEnd();

describe('an older note of a plan that shows people by an id', () => {
  it('has their names in the stamp of a card, as the tool writes them', () => {
    expect(named('assigned_to:\n  - u1\n  - "0b1c"\n  - u3\n  - u9')).toBe('assigned_to:\n  - Ana\n  - Ben | Sales\n  - "Yes"\n  - u9');
  });

  it('has them in the column of the board, and nowhere else', () => {
    expect(named('| u1 | [u1](a.md) | done | u1, 0b1c, u9 | | low | u1 |')).toBe('| u1 | [u1](a.md) | done | Ana, Ben \\| Sales, u9 | | low | u1 |');
  });

  it('keeps each other line, and stays as it is with no name or when it is of another source', () => {
    for (const line of ['  - u1, says Bo', 'u1', '- u1', '# u1', 'see | the | table | u1 | there', '| To do | [a](a.md) | done | Ben \\| Sales, u9 | |'])
      expect(named(line)).toBe(line);
    expect(named('  - u1', new Map())).toBe('  - u1');
    const other = noteOf('  - u1', 'https://example.com/');
    expect(withPlanPeople(other, NAMES)).toBe(other);
  });
});
