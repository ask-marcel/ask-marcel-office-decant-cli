import { describe, expect, it } from 'bun:test';
import { oneLine } from './one-line.ts';

describe('a name on one line', () => {
  it.each([
    ['Budget 2027', 'Budget 2027'],
    ['Budget\r\n\u2028## Fair\u0000', 'Budget ## Fair'],
    ['\u202eteguB\u202c \u2066x\u2069\u200f', 'teguB x'],
    ['\u0645\u064a\u0632\u0627\u0646\u064a\u0629', '\u0645\u064a\u0632\u0627\u0646\u064a\u0629'],
  ])('%j is %j', (name, line) => {
    expect(oneLine(name)).toBe(line);
  });
});
