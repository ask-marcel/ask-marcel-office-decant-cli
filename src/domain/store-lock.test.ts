import { describe, expect, it } from 'bun:test';
import { bootMark, isOtherProcess, lockText, parseLock } from './store-lock.ts';

const at = (time: string): string => `2026-12-23T${time}.000Z`;

describe('the start of the process in a lock', () => {
  it('is kept in the lock, and a lock with none, as 0.3.0 writes it, stays as it was', () => {
    const old = { pid: 7, started: at('09:00:00'), command: 'update' };
    const record = { ...old, process: at('08:59:59') };

    expect(parseLock(lockText(record))).toStrictEqual(record);
    expect(lockText(old)).toBe(`{"pid":7,"started":"${at('09:00:00')}","command":"update"}\n`);
    expect(parseLock(lockText(old))).toStrictEqual(old);
  });

  it('is left out when it is no text, and the lock counts all the same', () => {
    expect(parseLock('{"pid":7,"started":"x","command":"update","process":5}')).toStrictEqual({ pid: 7, started: 'x', command: 'update' });
  });
});

describe('is the process of an id another one than the one in the lock?', () => {
  it.each([
    ['one that started after it', at('09:00:00'), at('11:30:00'), true],
    ['one that started some more than a minute after it', at('09:00:00'), at('09:01:01'), true],
    ['one that started in the minute that is allowed', at('09:00:00'), at('09:01:00'), false],
    ['one that started before it, as after a clock that was set back', at('09:00:00'), at('07:00:00'), false],
    ['the same count from the same start of the computer', bootMark('a', '100'), bootMark('a', '100'), false],
    ['another count', bootMark('a', '100'), bootMark('a', '101'), true],
    ['the same count from another start of the computer', bootMark('a', '100'), bootMark('b', '100'), true],
    ['a time against a count', at('09:00:00'), bootMark('2026-12-24', '100'), false],
    ['a count against a time', bootMark('2020-01-01', '1'), at('09:00:00'), false],
    // `Date.parse` reads the year 500 in this one.
    ['a count that a date parser reads as an early time', bootMark('a', '500'), at('09:00:00'), false],
    ['a start that is no time', at('09:00:00'), 'soon', false],
    ['a start that the system does not give', at('09:00:00'), undefined, false],
    ['a lock with no start', undefined, at('11:30:00'), false],
  ])('%s', (_, kept, now, isOther) => {
    expect(isOtherProcess(kept, now)).toBe(isOther);
  });
});
