import { describe, expect, it } from 'bun:test';
import type { ProcessMark } from './store-lock.ts';
import { bootMark, FIRST_NAMESPACE, isOtherProcess, isOwnerGone, lockText, LOOK_MS, LOOKS, MOVE_MS, ownerText, parseLock, placeMark, watchingMessage } from './store-lock.ts';

const at = (time: string): string => `2026-12-23T${time}.000Z`;

describe('the start of the process in a lock', () => {
  it('is kept in the lock, and a lock with none, as 0.3.0 writes it, stays as it was', () => {
    const old = { pid: 7, started: at('09:00:00'), command: 'update' };
    const record = { ...old, mark: { process: at('08:59:59'), where: 'computer' } };

    expect(parseLock(lockText(record))).toStrictEqual(record);
    expect(lockText(old)).toBe(`{"pid":7,"started":"${at('09:00:00')}","command":"update"}\n`);
    expect(parseLock(lockText(old))).toStrictEqual(old);
  });

  it('is left out when it is not whole, and the lock counts all the same', () => {
    for (const more of ['"process":5,"where":"a"', '"process":"a","where":5', '"process":"a"', '"where":"a"'])
      expect(parseLock(`{"pid":7,"started":"x","command":"update",${more}}`)).toStrictEqual({ pid: 7, started: 'x', command: 'update' });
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
    const where = placeMark('computer', FIRST_NAMESPACE);
    const markOf = (process: string | undefined): ProcessMark | undefined => (process === undefined ? undefined : { process, where });
    expect(isOtherProcess(markOf(kept), markOf(now))).toBe(isOther);
  });

  const box = 'pid:[4026532700]';
  it.each([
    ['another container of the computer', [bootMark('a', '100'), placeMark('one', FIRST_NAMESPACE)], [bootMark('a', '101'), placeMark('one', box)], false],
    ['two containers', [bootMark('a', '100'), placeMark('one', 'pid:[4026532701]')], [bootMark('a', '101'), placeMark('one', box)], false],
    ['another computer, with a time', [at('09:00:00'), placeMark('one')], [at('11:30:00'), placeMark('two')], false],
    ['another computer, with a count', [bootMark('a', '100'), placeMark('one', FIRST_NAMESPACE)], [bootMark('b', '100'), placeMark('two', FIRST_NAMESPACE)], false],
    // The number of a namespace is given again too, and a container knows only its own processes.
    ['the same container', [bootMark('a', '100'), placeMark('one', box)], [bootMark('a', '101'), placeMark('one', box)], true],
    ['a container after a restart of the computer', [bootMark('a', '100'), placeMark('one', box)], [bootMark('b', '100'), placeMark('one', box)], false],
  ] as const)('%s', (_, [kept, there], [now, here], isOther) => {
    expect(isOtherProcess({ process: kept, where: there }, { process: now, where: here })).toBe(isOther);
  });
});

describe('the owner of the right to take a lock over', () => {
  it('is gone only when its process is gone in this place', () => {
    const [here, there] = [placeMark('one', FIRST_NAMESPACE), placeMark('one', 'pid:[4026532700]')];
    const isGone = (text: string, where = here): boolean => isOwnerGone(text, where, (pid) => pid === 0 || pid === 7);

    expect([isGone(ownerText(8, here)), isGone(ownerText(7, here)), isGone(ownerText(8, there))]).toEqual([true, false, false]);
    expect([isGone(ownerText(8, ''), ''), isGone('8'), isGone('', ''), isGone('soon', '')]).toEqual([true, false, false, false]);
  });
});

describe('the place of a process', () => {
  it('is only the computer where no namespace is known', () => {
    expect([placeMark('one'), placeMark('one', FIRST_NAMESPACE)]).toEqual(['one', 'one pid:[4026531836]']);
  });
});

describe('the times of a lock', () => {
  it('give a run 20 moves before another one takes its lock over', () => {
    expect([MOVE_MS, LOOK_MS, LOOKS]).toEqual([15_000, 5000, 60]);
    expect((LOOK_MS * LOOKS) / MOVE_MS).toBeGreaterThanOrEqual(20);
  });

  it('are the five minutes that a person reads', () => {
    expect(watchingMessage('C:/kb')).toContain(`up to ${(LOOK_MS * LOOKS) / 60_000} minutes`);
  });
});

describe('a damaged lock file', () => {
  it.each(['', '\n', '{"pid":7,"sta', '5\n', '"text"\n', 'null\n', '[]\n', '{}\n', '\0\0\0\0', '{"pid":"7","started":"x","command":"update"}\n'])('%j names no run', (text) => {
    expect(parseLock(text)).toBeUndefined();
  });
});
