import { describe, expect, it } from 'bun:test';
import { parseAskFirst, stillWaiting } from './ask-first.ts';
import { emptyMailboxState, parseMailboxState } from './mail-state.ts';

describe('the folders that the next run asks for first', () => {
  it('are read back from the state of the mailbox', () => {
    const parsed = parseMailboxState({ ...emptyMailboxState(), askFirst: { mail: ['old', 3], inside: ['travel'] } });

    expect(parsed.ok && parsed.value.askFirst).toEqual({ mail: ['old'], inside: ['travel'] });
  });

  it.each([[undefined], [null], ['old'], [{}], [{ mail: 'old', inside: [] }]])('are none in a state that says %p', (raw) => {
    expect(parseAskFirst(raw)).toStrictEqual({});
  });

  it('leave the line when they were there and asked for, or when they are gone', () => {
    const there = ['b', 'c'].map((id) => ({ id, name: id, childCount: 0, itemCount: 0 }));

    expect(stillWaiting(['a', 'b', 'c'], there, ['c'], false)).toEqual(['c']);
    expect(stillWaiting(['a', 'b', 'c'], there, ['c'], true)).toEqual(['a', 'c']);
  });
});
